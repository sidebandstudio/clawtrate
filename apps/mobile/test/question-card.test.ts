// A bot's questions on iPhone (#57), rendered: the real chat and its question cards over the real
// core client and bridge session, against the in-memory gateway core's own tests use, as
// composer.test.ts draws the composer. React Native's components are host elements that keep
// their props; the parts that draw files, markdown, avatars and the strip are left out. A
// control is found as VoiceOver finds it, by its role and name, or by its test id as the
// Simulator checks do.

import {
  AttachmentStore,
  createBridgeSession,
  lateAnswerId,
  utf8Bytes,
  type BridgeCommand,
  type ClawtrateClient,
  type ClawtrateState,
  type OutgoingMessage,
  type Task,
} from "@clawtrate/core";
import {
  createElement,
  useEffect,
  useSyncExternalStore,
  type ComponentProps,
  type ReactElement,
} from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentEvent,
  grantingGateway,
  KEY,
  openTask,
} from "../../../packages/core/test/client-harness.ts";
import {
  deferred,
  GatewayError,
  memoryStorage,
  sleep,
  until,
  type FakeGateway,
} from "../../../packages/core/test/fake-gateway.ts";
import { askUserQuestionId } from "../../../packages/core/src/action-feed.ts";
import { READ_SCOPE, WRITE_SCOPE } from "../../../packages/core/src/scopes.ts";
import { historyStamps } from "../src/bot-files.ts";
import { createAttached } from "../src/attached.ts";
import type { ChatMenuButton } from "../src/components/ChatMenuButton.tsx";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { VerticalBarHost, type BarProps } from "../src/components/VerticalBar.tsx";
import { createDrafts, draftKey } from "../src/drafts.ts";
import { createQuestionDrafts, questionKey } from "../src/question-drafts.ts";
import { COMPOSER_WORDS } from "../src/presentation/composer.ts";
import { createSharing, SAVE_TO_FILES } from "../src/host/share.ts";
import { REDACTED } from "../src/host/secrets.ts";
import { CHAT_MIN, type WindowShape } from "../src/presentation/panes.ts";
import { CLOSED_UNKNOWN } from "../src/presentation/questions.ts";
import { conversationRows, type ConversationRow } from "../src/presentation/conversation-list.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { S } from "../src/theme/index.ts";
import { CHAT_HEADER_FADE } from "../src/presentation/chat-header-layout.ts";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { startSwipe, swipeHandlers } from "./swipe-back-native.ts";
import { DARK, LIGHT } from "../src/theme/tokens.ts";

const native = vi.hoisted(() => ({
  window: { width: 390, height: 844, fontScale: 1, scale: 3 },
  announced: [] as string[],
  focused: [] as string[],
  gatewayRead: vi.fn(),
  sheet: [] as Array<{ options: string[]; choose: (index: number) => void }>,
}));

vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  View: "View",
  Text: "Text",
  ScrollView: "ScrollView",
  Pressable: "Pressable",
  TextInput: "TextInput",
  Keyboard: {
    dismiss: () => {},
    addListener: () => ({ remove: () => {} }),
    metrics: () => undefined,
  },
  ActionSheetIOS: {
    showActionSheetWithOptions: (
      { options }: { options: string[] },
      choose: (index: number) => void,
    ) => native.sheet.push({ options, choose }),
    dismissActionSheet: () => {},
  },
  Image: "Image",
  useWindowDimensions: () => native.window,
  AccessibilityInfo: {
    isReduceMotionEnabled: async () => true,
    addEventListener: () => ({ remove: () => {} }),
    announceForAccessibilityWithOptions: (words: string) => native.announced.push(words),
    sendAccessibilityEvent: (node: { id?: string }) => {
      if (node.id) native.focused.push(node.id);
    },
  },
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/components/BotFiles.tsx", () => ({ BotFiles: "BotFiles" }));
vi.mock("../src/components/ChatMenuButton.tsx", () => ({
  ChatMenuButton: (props: ComponentProps<typeof ChatMenuButton>) => {
    useEffect(() => {
      if (props.focus) native.focused.push("chat-more");
    }, [props.focus]);
    return createElement("View", {
      ...props,
      testID: "chat-more",
      accessibilityRole: "button",
      accessibilityLabel: props.buttonLabel,
    });
  },
}));
vi.mock("../src/components/Markdown.tsx", () => ({ Markdown: "Markdown" }));
vi.mock("../src/components/SentFiles.tsx", () => ({ SentFiles: "SentFiles" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/Strip.tsx", async (load) => ({
  ...(await load<typeof StripModule>()),
  StatusStrip: "StatusStrip",
}));
// The chat's read of its task has tests of its own (engine-task-read.test.ts).
vi.mock("../src/gateway-read.ts", async (load) => ({
  ...(await load<typeof GatewayReadModule>()),
  useGatewayRead: (...args: Parameters<typeof GatewayReadModule.useGatewayRead>) =>
    native.gatewayRead(...args),
}));
vi.mock("../src/host/index.ts", () => ({
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * A credential the gateway echoes back: it is never shown. Not the fake gateway's own device
 * token ("device-token"): the client takes a token it holds out of a question's text itself,
 * before this host's redaction sees it.
 */
const SECRET = "host-secret-7f3a9c2e";
const BOT = {
  id: "otto",
  name: "Otto",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
};
const TASK: Task = {
  key: KEY,
  botId: "otto",
  sessionId: null,
  title: "Saturday",
  preview: null,
  updatedAt: null,
  status: "idle",
  unread: false,
};
/** The task as its row says it while it waits for an answer. */
const WAITING: Task = { ...TASK, status: "waiting", waitingFor: "question", waitingSince: 1 };
const RUN = "run-q";

const ROUTE = {
  questionId: "route",
  header: "Route",
  question: "Which route should I plan for Saturday?",
  options: [
    { label: "Lake loop", description: "3 miles, mostly flat" },
    { label: "Ridge trail", description: "6 miles, one steep climb" },
    { label: "Town walk" },
  ],
  isOther: true,
};
const PACKING = {
  questionId: "packing",
  header: "Packing",
  question: "What should I pack?",
  multiSelect: true,
  options: [{ label: "Rain shell" }, { label: "Snacks" }, { label: "Water" }, { label: "Map" }],
  isOther: true,
};
const TIME = {
  questionId: "start_time",
  header: "Start",
  question: "When should we leave?",
  options: [{ label: "8:00" }, { label: "9:30" }],
  isOther: true,
};

/** The question an ask-user call of the run asks, under the gateway's id for that call. */
const ASKED = askUserQuestionId(RUN, "call_ask");

const record = (questions: unknown[], id = ASKED) => ({
  id,
  questions,
  agentId: "otto",
  sessionKey: KEY,
  runId: RUN,
  createdAtMs: 1,
  expiresAtMs: 9_000_000_000_000,
  status: "pending",
});

beforeEach(() => {
  native.window = { width: 390, height: 844, fontScale: 1, scale: 3 };
  native.announced = [];
  native.focused = [];
  windowed.chat = [0, 0, 390, 400];
  windowed.field = [0, 120, 390, 48];
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
});
/** What each test drew and opened: put away after it, also when an assertion failed. */
const live = { renderers: [] as ReactTestRenderer[], clients: [] as ClawtrateClient[] };
afterEach(async () => {
  for (const renderer of live.renderers.splice(0)) {
    try {
      await act(async () => renderer.unmount());
    } catch {
      // A test that unmounted it already.
    }
  }
  for (const client of live.clients.splice(0)) client.stop();
  vi.unstubAllGlobals();
});

/**
 * A gateway whose run asks: `question.list` lists what is still open, as a real one does, and
 * `question.resolve` takes an answer or a dismissal once, as the gateway records it.
 */
function asking(gateway: FakeGateway) {
  const open = new Map<string, unknown>();
  gateway.handlers["question.list"] = () => ({ questions: [...open.values()] });
  gateway.handlers["question.resolve"] = (params) => {
    const sent = params as { id: string; cancel?: boolean; answers?: unknown };
    open.delete(sent.id);
    return sent.cancel ? { status: "cancelled" } : { status: "answered", answers: sent.answers };
  };
  return {
    open,
    /** The run starts and asks. */
    ask: (asked: ReturnType<typeof record>) => {
      open.set(asked.id, asked);
      gateway.emit("agent", agentEvent(RUN, 1, "lifecycle", { phase: "start" }));
      gateway.emit("question.requested", asked);
    },
  };
}

/**
 * The app's runtime over a client: its bridge session, its scrubbing, and its drafts. `refuse`
 * stands for a refusal before core marks the card (the bridge's or core's own checks).
 */
function runtimeOf(client: ClawtrateClient) {
  const session = createBridgeSession(client);
  const commands: BridgeCommand[] = [];
  const refusals: Error[] = [];
  const runtime = {
    client,
    send: (command: BridgeCommand) => {
      commands.push(command);
      const refused = command.type === "answerQuestion" ? refusals.shift() : undefined;
      return refused ? Promise.reject(refused) : session.apply(command);
    },
    redact: (text: string) => text.replaceAll(SECRET, REDACTED),
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts: createDrafts(memoryStorage(), client.store),
    questions: createQuestionDrafts(client.store),
    // Files have checks of their own (attachments.test.ts).
    attached: createAttached(new AttachmentStore({ newId: () => "file" }), {
      read: async () => "",
      remove: () => {},
    }),
  } as unknown as Runtime;
  return { runtime, commands, refuse: (error: Error) => refusals.push(error) };
}

/** Where the chat and a card's own field are in the window: the chat 400 points tall at the top. */
const windowed = { chat: [0, 0, 390, 400], field: [0, 120, 390, 48] };
const measured = (at: () => number[]) => ({
  measureInWindow: (done: (x: number, y: number, w: number, h: number) => void) =>
    done(...(at() as [number, number, number, number])),
});
const scroll = {
  scrollTo: vi.fn(),
  scrollToEnd: vi.fn(),
  ...measured(() => windowed.chat),
};
const input = { focus: vi.fn() };
const fieldRow = measured(() => windowed.field);
const createNodeMock = (element: ReactElement) =>
  element.type === "ScrollView"
    ? scroll
    : element.type === "TextInput"
      ? input
      : (element.props as { testID?: string }).testID === "question-own-row"
        ? fieldRow
        : element.type === "View" &&
            (element.props as { accessibilityRole?: string }).accessibilityRole === "header"
          ? { id: "file-heading" }
          : null;

type Screen = {
  shape?: WindowShape;
  BarView?: (props: BarProps) => ReactElement;
  task?: Task;
  swipe?: boolean;
  onRead?: () => void;
  dark?: boolean;
  state?: (state: ClawtrateState) => ClawtrateState;
  /** The runtime of a chat drawn before: its drafts are kept. */
  runtime?: ReturnType<typeof runtimeOf>;
};
type Drawn = {
  renderer: ReactTestRenderer;
  commands: BridgeCommand[];
  runtime: ReturnType<typeof runtimeOf>;
};

async function draw(client: ClawtrateClient, screen: Screen = {}): Promise<Drawn> {
  const made = screen.runtime ?? runtimeOf(client);
  const { runtime, commands } = made;
  function Live({ task, state: shape, swipe, onRead }: Screen) {
    const live = useSyncExternalStore(client.store.subscribe, client.store.get);
    return createElement(Chat, {
      state: shape ? shape(live) : live,
      bot: BOT,
      task: task ?? TASK,
      now: 0,
      onBack: () => {},
      onRead: onRead ?? (() => {}),
      ...(swipe ? { backSwipe: { page: "chat" } } : {}),
    });
  }
  let renderer!: ReactTestRenderer;
  await act(async () => {
    const chat = createElement(Live, screen);
    renderer = create(
      createElement(
        RuntimeContext.Provider,
        { value: runtime },
        createElement(
          ThemeContext.Provider,
          { value: themeFor(screen.dark ? "dark" : "light") },
          screen.shape && screen.BarView
            ? createElement(
                VerticalBarHost.Provider,
                { value: { shape: screen.shape, BarView: screen.BarView } },
                chat,
              )
            : chat,
        ),
      ),
      { createNodeMock },
    );
  });
  live.renderers.push(renderer);
  return { renderer, commands, runtime: made };
}

function textOf(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}
const isHost = (node: ReactTestInstance) => typeof node.type === "string";
/** Whether a node is this mocked host element: "Text", "View", "Path". */
const drawnAs = (node: ReactTestInstance, host: string) => (node.type as unknown) === host;
const all = (drawn: Drawn, id: string) =>
  drawn.renderer.root.findAll((node) => isHost(node) && node.props.testID === id);
const one = (drawn: Drawn, id: string) => {
  const found = all(drawn, id);
  expect(found, id).toHaveLength(1);
  return found[0]!;
};
const within = (node: ReactTestInstance, id: string) =>
  node.findAll((each) => isHost(each) && each.props.testID === id);
/** The buttons VoiceOver reads with this name. */
const buttons = (drawn: Drawn, name: string) =>
  drawn.renderer.root.findAll(
    (node) =>
      isHost(node) &&
      node.props.accessibilityRole === "button" &&
      ((node.props.accessibilityLabel as string | undefined) ?? textOf(node)) === name,
  );
/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));
const settle = (check: () => boolean) => act(() => until(check));
const option = (drawn: Drawn, letter: string) => one(drawn, `question-option-${letter}`);
/** The answer rows of the folded card: letter and words. */
const answers = (drawn: Drawn) => all(drawn, "question-answer").map((row) => textOf(row));
/** The text colour a Txt drew with. */
const colourOf = (node: ReactTestInstance) =>
  ([node.props.style].flat(3) as Array<{ color?: string } | undefined>).find((s) => s?.color)
    ?.color;
/** The nearest host element above `node` that reports its layout. */
function laidOutAbove(node: ReactTestInstance): ReactTestInstance {
  let at = node.parent;
  while (at && !(isHost(at) && typeof at.props.onLayout === "function")) at = at.parent;
  if (!at) throw new Error("nothing above reports its layout");
  return at;
}
const layout = (y: number, height: number, width = 390) => ({
  nativeEvent: { layout: { x: 0, y, width, height } },
});

/** A task open on the gateway, with a run of Otto's that asks this. */
async function asked(questions: unknown[], options: Parameters<typeof openTask>[0] = {}) {
  const opened = await openTask(options);
  live.clients.push(opened.client);
  const gateway = asking(opened.gateway);
  gateway.ask(record(questions));
  await until(() => opened.transcript().questions.length === 1);
  return { ...opened, ...gateway };
}

describe("F-674: a question after the gateway's wait", () => {
  const sessionId = "session-question";
  const callId = "call_ask";
  const start = 1_700_000_000_000;
  const about = `About your question "${ROUTE.question}": Lake loop`;
  const questionText = (kind: string) =>
    kind === "default" ? "How long should I keep the old cache?" : ROUTE.question;

  async function expired(kind: "needs" | "default" | "plain", followed = false) {
    const gateway = grantingGateway();
    const sessions = () => ({
      sessions: [{ key: KEY, sessionId, label: TASK.title, status: "done", updatedAt: start }],
    });
    gateway.handlers["agents.list"] = () => ({
      agents: [{ id: "otto", identity: { name: "Otto" } }],
    });
    gateway.handlers["sessions.list"] = sessions;
    gateway.handlers["sessions.subscribe"] = () => ({ subscribed: true, list: sessions() });
    gateway.handlers["users.prefs.get"] = () => ({ status: "no-profile" });
    const id = kind === "plain" ? "route" : `${kind}_route`;
    const seconds = kind === "plain" ? 40 : 3600;
    gateway.handlers["chat.history"] = () => ({
      sessionId,
      messages: [
        {
          role: "user",
          timestamp: start + 90,
          content: about,
          __openclaw: { id: "before", seq: 1, idempotencyKey: `${RUN}:user` },
        },
        {
          role: "assistant",
          timestamp: start,
          content: [
            {
              type: "toolCall",
              id: callId,
              name: "ask_user",
              arguments: {
                timeoutSeconds: seconds,
                questions: [
                  {
                    id,
                    question: questionText(kind),
                    options: (kind === "default"
                      ? ["A week", "Two weeks"]
                      : ["Lake loop", "Ridge trail"]
                    ).map((label) => ({ label })),
                  },
                ],
              },
            },
          ],
          __openclaw: { id: "call", seq: 2, runId: RUN },
        },
        {
          role: "toolResult",
          toolCallId: callId,
          toolName: "ask_user",
          content: [{ type: "text", text: 'No answer arrived.\n\n{"status":"no_answer"}' }],
          details: { status: "no_answer" },
          timestamp: start + seconds * 1000,
          __openclaw: { id: "result", seq: 3, runId: RUN },
        },
        ...(followed
          ? [
              {
                role: "user",
                timestamp: start - 90,
                content: "What's the weather?",
                __openclaw: { id: "after", seq: 4 },
              },
            ]
          : []),
      ],
    });
    const opened = await openTask({ gateway });
    live.clients.push(opened.client);
    await until(() => opened.client.state.discovery.tasksRead?.gatewayId === "gateway-test");
    return opened;
  }

  it("F-674: a needs card stays open with its field and the task waits until a message follows", async () => {
    const { client, gateway } = await expired("needs");
    const row = () =>
      conversationRows(client.state, [BOT], {}, start, null).find(
        (row): row is ConversationRow => row.key === KEY,
      );
    await until(() => client.state.openQuestions?.open.some((entry) => entry.key === KEY) === true);
    expect(row()).toMatchObject({ state: "waiting", preview: "Waiting for you" });
    const drawn = await draw(client);
    const card = one(drawn, "late-question-card");
    expect(within(card, "question-option-A")).toHaveLength(1);
    expect(within(card, "question-own")).toHaveLength(1);
    expect(within(card, "late-question-line")).toHaveLength(0);
    expect(all(drawn, "question-folded")).toHaveLength(0);

    // Two taps before React redraws still go through the bridge once.
    const pressOption = option(drawn, "A").props.onPress;
    await act(async () => {
      pressOption();
      pressOption();
    });
    await settle(() => gateway.calls("chat.send").length === 1 && row()?.state !== "waiting");
    expect(drawn.commands.filter((each) => each.type === "answerLateQuestion")).toHaveLength(1);
    expect(gateway.calls("chat.send")).toEqual([
      expect.objectContaining({
        message: about,
        idempotencyKey: lateAnswerId(sessionId, RUN, callId),
      }),
    ]);
    expect(gateway.calls("question.resolve")).toEqual([]);
    expect(one(drawn, "late-question-folded").props.accessibilityLabel).toBe(
      `Otto asked · ${ROUTE.question}`,
    );
    expect(all(drawn, "late-question-card")).toHaveLength(0);
  });

  it("F-674: an unrelated message after the call folds the card even with an earlier timestamp", async () => {
    const { client } = await expired("needs", true);
    const drawn = await draw(client);
    expect(one(drawn, "late-question-folded").props.accessibilityLabel).toBe(
      `Otto asked · ${ROUTE.question}`,
    );
    expect(all(drawn, "question-option-A")).toHaveLength(0);
    expect(all(drawn, "question-own")).toHaveLength(0);
  });

  it("F-674: keeps a typed draft through expiry and while another message is on its way", async () => {
    const { client, gateway } = await expired("needs");
    const made = runtimeOf(client);
    const place = made.runtime.drafts.place(client.state.connection, KEY).key;
    const liveKey = questionKey(place, ASKED);
    made.runtime.questions.update(liveKey, (entry) => ({
      ...entry,
      choices: { needs_route: { picked: [], own: "The coast instead" } },
    }));
    const drawn = await draw(client, { runtime: made });
    expect(one(drawn, "question-own").props.value).toBe("The coast instead");
    expect(made.runtime.questions.get(liveKey).choices).toEqual({});

    const note: OutgoingMessage = {
      id: "another-message",
      text: "What's the weather?",
      mode: "new",
      status: "sending",
      runId: null,
      messageSeq: null,
      leftAt: null,
      createdAt: start,
      attachments: [],
      error: null,
    };
    const show = (status: OutgoingMessage["status"]) =>
      act(async () => {
        client.store.update((state) => ({
          ...state,
          transcripts: {
            ...state.transcripts,
            [KEY]: { ...state.transcripts[KEY]!, outbox: [{ ...note, status }] },
          },
        }));
      });
    await show("sending");
    expect(all(drawn, "late-question-folded")).toHaveLength(1);
    await show("cancelled");
    expect(one(drawn, "question-own").props.value).toBe("The coast instead");
    expect(gateway.calls("chat.send")).toEqual([]);
  });

  it("F-674: a timed-out question states the default before the choices and takes no answer", async () => {
    const { client, gateway } = await expired("default");
    const drawn = await draw(client);
    const line = one(drawn, "late-question-line");
    expect(textOf(line)).toBe("No answer in time. Otto went with A week.");
    expect(colourOf(line)).toBe(LIGHT["text-muted"]);
    const ids = one(drawn, "late-question-card")
      .findAll((node) => typeof node.type === "string")
      .map((node) => node.props.testID);
    expect(ids.indexOf("late-question-line")).toBeLessThan(ids.indexOf("question-option-A"));
    expect(option(drawn, "A").props.disabled).toBe(true);
    expect(option(drawn, "B").props.disabled).toBe(true);
    expect(all(drawn, "question-own")).toHaveLength(0);
    expect(all(drawn, "question-dismiss")).toHaveLength(0);
    await press(option(drawn, "A"));
    expect(gateway.calls("chat.send")).toEqual([]);
  });

  it("F-674: an unmarked late question says the bot was free to carry on", async () => {
    const { client } = await expired("plain");
    const drawn = await draw(client);
    expect(textOf(one(drawn, "late-question-line"))).toBe(
      "No answer in 40 seconds, so Otto was free to carry on without one.",
    );
  });

  it("F-674: a cancelled answer tells the person to write in the chat", async () => {
    const { client, gateway } = await expired("needs");
    client.store.update((state) => ({
      ...state,
      transcripts: {
        ...state.transcripts,
        [KEY]: {
          ...state.transcripts[KEY]!,
          outbox: [
            {
              id: lateAnswerId(sessionId, RUN, callId),
              text: about,
              status: "cancelled",
              mode: "new",
              runId: null,
              messageSeq: null,
              leftAt: null,
              createdAt: start,
              attachments: [],
              error: null,
            },
          ],
        },
      },
    }));
    const drawn = await draw(client);
    await press(option(drawn, "A"));
    expect(textOf(one(drawn, "question-error"))).toBe(
      "Your answer was cancelled. Write it in the conversation instead.",
    );
    expect(gateway.calls("chat.send")).toEqual([]);
  });

  it("F-674: the X skips a live needs question through the gateway", async () => {
    const { client, gateway } = await asked([{ ...ROUTE, questionId: "needs_route" }]);
    const drawn = await draw(client);
    const [skip] = buttons(drawn, "Skip Otto's question");
    await press(skip!);
    await settle(() => gateway.calls("question.resolve").length === 1);
    expect(gateway.calls("question.resolve")).toEqual([
      {
        id: ASKED,
        answers: {
          answers: { needs_route: ["Skipped. Don't do anything that needed my answer."] },
        },
      },
    ]);
    expect(gateway.calls("chat.send")).toEqual([]);
  });
});

describe("a bot's question in a task's chat (F-112)", () => {
  it("F-112: shows the question, Dismiss, the options A to C with their grey second lines, and Type your own answer; VoiceOver reads each option as a button with its letter, words, second line and state", async () => {
    const { client } = await asked([ROUTE]);
    const drawn = await draw(client);
    const card = one(drawn, "question-card");
    expect(textOf(one(drawn, "question-title"))).toBe("Which route should I plan for Saturday?");
    expect(one(drawn, "question-title").props.accessibilityRole).toBe("header");
    expect(buttons(drawn, "Dismiss Otto's question")).toHaveLength(1);
    expect(["A", "B", "C"].map((letter) => option(drawn, letter).props)).toMatchObject([
      {
        accessibilityRole: "button",
        accessibilityLabel: "A, Lake loop, 3 miles, mostly flat",
        accessibilityState: { selected: false, disabled: false },
      },
      { accessibilityLabel: "B, Ridge trail, 6 miles, one steep climb" },
      { accessibilityLabel: "C, Town walk" },
    ]);
    expect(all(drawn, "question-option-D")).toHaveLength(0);
    // The second lines are grey, and only an option with a description has one.
    const subs = within(card, "question-option-sub");
    expect(subs.map(textOf)).toEqual(["3 miles, mostly flat", "6 miles, one steep climb"]);
    expect(subs.map(colourOf)).toEqual([LIGHT["text-muted"], LIGHT["text-muted"]]);
    expect(one(drawn, "question-own").props).toMatchObject({
      placeholder: "Type your own answer",
      accessibilityLabel: "Type your own answer",
    });
    // One answer is answered by a tap: no "Choose all that apply" and no Send answer.
    expect(all(drawn, "question-hint")).toHaveLength(0);
    expect(all(drawn, "question-send")).toHaveLength(0);
    client.stop();
  });
});

describe("answering (F-113, F-114, F-303, F-302)", () => {
  it("F-113: a tap shows the choice at once and answers once; the card folds to one dimmed row with the letter, the answer and a check, read as one sentence", async () => {
    const { client, gateway, transcript } = await asked([ROUTE]);
    const reply = deferred<unknown>();
    const take = gateway.handlers["question.resolve"]!;
    gateway.handlers["question.resolve"] = (params) => reply.promise.then(() => take(params));
    const drawn = await draw(client);
    await press(option(drawn, "A"));
    // At once, before the gateway answers: chosen, and sending.
    expect(option(drawn, "A").props.accessibilityState).toMatchObject({ selected: true });
    expect(textOf(one(drawn, "question-sending"))).toBe("Sending…");
    // Another tap while it goes sends nothing more.
    await press(option(drawn, "B"));
    await settle(() => gateway.calls("question.resolve").length === 1);
    await sleep(20);
    expect(gateway.calls("question.resolve")).toEqual([
      { id: ASKED, answers: { answers: { route: ["Lake loop"] } } },
    ]);
    reply.resolve(undefined);
    await settle(() => transcript().questions[0]!.status === "answered");
    expect(all(drawn, "question-card")).toHaveLength(0);
    const folded = one(drawn, "question-folded");
    expect(within(folded, "question-folded-title").map(textOf)).toEqual([
      "Which route should I plan for Saturday?",
    ]);
    expect(answers(drawn)).toEqual(["ALake loop"]);
    // Dimmed: the title and the answer in the muted colour; the check in the accent.
    const words = folded.findAll((node) => drawnAs(node, "Text"));
    expect(new Set(words.map(colourOf))).toEqual(new Set([LIGHT["text-muted"]]));
    expect(folded.findAll((node) => drawnAs(node, "Path"))[0]?.props.stroke).toBe(LIGHT.accent);
    expect(folded.props).toMatchObject({
      accessible: true,
      accessibilityLabel: "Which route should I plan for Saturday? Answered A, Lake loop.",
    });
    client.stop();
  });

  it("F-113: once the run ends, the folded card stands where the bot's ask-user call was, so the question shows once", async () => {
    const { client, gateway, transcript } = await asked([ROUTE]);
    const drawn = await draw(client);
    await press(option(drawn, "B"));
    await settle(() => transcript().questions[0]!.status === "answered");
    gateway.handlers["chat.history"] = () => ({
      messages: [
        { role: "user", content: "Plan Saturday", __openclaw: { id: "u1", seq: 1 } },
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call_ask",
              name: "ask_user",
              arguments: { questions: [ROUTE] },
            },
          ],
          __openclaw: { id: "a1", seq: 2, runId: RUN },
        },
        {
          role: "toolResult",
          toolCallId: "call_ask",
          isError: false,
          content: [{ type: "text", text: "Route: Ridge trail" }],
          details: { status: "answered", answers: { answers: { route: ["Ridge trail"] } } },
          __openclaw: { id: "t1", seq: 3, runId: RUN },
        },
        {
          role: "assistant",
          content: [{ type: "text", text: "Ridge trail it is." }],
          __openclaw: { id: "a2", seq: 4, runId: RUN },
        },
      ],
      hasMore: false,
    });
    gateway.emit("chat", { runId: RUN, sessionKey: KEY, seq: 5, state: "final" });
    // History holds the run as one row: the call, then the reply.
    await settle(() => transcript().items.length === 2);
    const order = drawn.renderer.root
      .findAll(
        (node) =>
          isHost(node) &&
          ["turn-user", "turn-bot", "action-line", "question-folded", "question-card"].includes(
            node.props.testID,
          ),
      )
      .map((node) => node.props.testID as string);
    expect(order).toEqual(["turn-user", "question-folded", "turn-bot"]);
    expect(answers(drawn)).toEqual(["BRidge trail"]);
    client.stop();
  });

  it("F-114: a multiple-choice question says Choose all that apply and sends every option chosen; the folded card shows each", async () => {
    const { client, gateway, transcript } = await asked([PACKING]);
    const drawn = await draw(client);
    expect(textOf(one(drawn, "question-hint"))).toBe("Choose all that apply.");
    expect(textOf(one(drawn, "question-progress"))).toBe("Nothing chosen yet");
    expect(one(drawn, "question-send").props.accessibilityState).toMatchObject({ disabled: true });
    for (const letter of ["D", "B", "A", "B"]) await press(option(drawn, letter));
    expect(
      ["A", "B", "C", "D"].map((l) => option(drawn, l).props.accessibilityState.selected),
    ).toEqual([true, false, false, true]);
    expect(textOf(one(drawn, "question-progress"))).toBe("2 chosen");
    // Nothing goes until Send answer.
    expect(gateway.calls("question.resolve")).toEqual([]);
    const reply = deferred<unknown>();
    const take = gateway.handlers["question.resolve"]!;
    gateway.handlers["question.resolve"] = (params) => reply.promise.then(() => take(params));
    // Pressed twice, and an option tapped while it goes: one answer, and the choice stays.
    await press(one(drawn, "question-send"));
    expect(textOf(one(drawn, "question-send"))).toBe("Sending…");
    await press(one(drawn, "question-send"));
    await press(option(drawn, "C"));
    expect(["A", "C", "D"].map((l) => option(drawn, l).props.accessibilityState.selected)).toEqual([
      true,
      false,
      true,
    ]);
    expect(drawn.commands.filter((command) => command.type === "answerQuestion")).toHaveLength(1);
    reply.resolve(undefined);
    await settle(() => transcript().questions[0]!.status === "answered");
    expect(gateway.calls("question.resolve")).toEqual([
      { id: ASKED, answers: { answers: { packing: ["Rain shell", "Map"] } } },
    ]);
    expect(answers(drawn)).toEqual(["ARain shell", "DMap"]);
    client.stop();
  });

  it("F-114: with several questions, Send answers waits until each has an answer, and each has its own field", async () => {
    const { client, gateway, transcript } = await asked([ROUTE, TIME]);
    const drawn = await draw(client);
    expect(textOf(one(drawn, "question-title"))).toBe("Otto has 2 questions");
    expect(buttons(drawn, "Dismiss Otto's questions")).toHaveLength(1);
    expect(all(drawn, "question-own").map((field) => field.props.accessibilityLabel)).toEqual([
      "Type your own answer to question 1",
      "Type your own answer to question 2",
    ]);
    const [first] = all(drawn, "question-item");
    await press(within(first!, "question-option-B")[0]!);
    expect(textOf(one(drawn, "question-progress"))).toBe("1 of 2 answered");
    expect(one(drawn, "question-send").props.accessibilityState).toMatchObject({ disabled: true });
    await act(async () => all(drawn, "question-own")[1]!.props.onChangeText("Noon"));
    expect(textOf(one(drawn, "question-send"))).toBe("Send answers");
    await press(one(drawn, "question-send"));
    await settle(() => transcript().questions[0]!.status === "answered");
    expect(gateway.calls("question.resolve")).toEqual([
      { id: ASKED, answers: { answers: { route: ["Ridge trail"], start_time: ["Noon"] } } },
    ]);
    expect(answers(drawn)).toEqual(["BRidge trail", "Noon"]);
    client.stop();
  });

  it("F-303: a typed answer is sent as typed, from Return or the round button, and shown in the folded card", async () => {
    const { client, gateway, transcript } = await asked([ROUTE]);
    const drawn = await draw(client);
    // Nothing typed, nothing to send.
    expect(one(drawn, "question-send-own").props.accessibilityState).toMatchObject({
      disabled: true,
    });
    await act(async () => one(drawn, "question-own").props.onSubmitEditing());
    expect(gateway.calls("question.resolve")).toEqual([]);
    await act(async () => one(drawn, "question-own").props.onChangeText("Coast weekend"));
    expect(one(drawn, "question-own").props.returnKeyType).toBe("send");
    await act(async () => one(drawn, "question-own").props.onSubmitEditing());
    await settle(() => transcript().questions[0]!.status === "answered");
    expect(gateway.calls("question.resolve")).toEqual([
      { id: ASKED, answers: { answers: { route: ["Coast weekend"] } } },
    ]);
    // A typed answer has no letter.
    expect(answers(drawn)).toEqual(["Coast weekend"]);
    client.stop();
  });

  it("F-302: Dismiss tells the bot there is no answer and folds the card to Dismissed", async () => {
    const { client, gateway, transcript } = await asked([ROUTE]);
    const drawn = await draw(client);
    await press(buttons(drawn, "Dismiss Otto's question")[0]!);
    await settle(() => transcript().questions[0]!.status === "dismissed");
    expect(gateway.calls("question.resolve")).toEqual([{ id: ASKED, cancel: true }]);
    expect(all(drawn, "question-note").map(textOf)).toEqual(["Dismissed"]);
    expect(answers(drawn)).toEqual([]);
    expect(one(drawn, "question-folded").props.accessibilityLabel).toBe(
      "Which route should I plan for Saturday? Dismissed.",
    );
    client.stop();
  });

  it("a question answered on another device folds here too", async () => {
    const { client, gateway, transcript } = await asked([ROUTE]);
    const drawn = await draw(client);
    gateway.emit("question.resolved", {
      id: ASKED,
      status: "answered",
      answers: { answers: { route: ["Town walk"] } },
    });
    await settle(() => transcript().questions[0]!.status === "answered");
    expect(answers(drawn)).toEqual(["CTown walk"]);
    expect(gateway.calls("question.resolve")).toEqual([]);
    client.stop();
  });

  it("a card whose run ended closes as the desktop's does", async () => {
    const { client, gateway, transcript, open } = await asked([ROUTE]);
    const drawn = await draw(client);
    open.clear();
    gateway.emit("chat", { runId: RUN, sessionKey: KEY, seq: 2, state: "final" });
    await settle(() => transcript().questions[0]!.status === "closed");
    expect(all(drawn, "question-card")).toHaveLength(0);
    expect(all(drawn, "question-note").map(textOf)).toEqual(["Closed: the run ended"]);
    client.stop();
  });
});

describe("when answering fails (F-113)", () => {
  it("a refusal keeps the choice and says why in the gateway's words, scrubbed; Try again sends the same answer once more, and only once", async () => {
    const { client, gateway, transcript } = await asked([ROUTE]);
    const take = gateway.handlers["question.resolve"]!;
    gateway.handlers["question.resolve"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: `Refused for ${SECRET}` });
    };
    const drawn = await draw(client);
    await press(option(drawn, "B"));
    await settle(() => transcript().questions[0]!.error !== null);
    const error = one(drawn, "question-error");
    expect(error.props.accessibilityRole).toBe("alert");
    expect(textOf(error)).toContain("Couldn't send.");
    expect(textOf(error)).toContain(`Refused for ${REDACTED}`);
    expect(textOf(drawn.renderer.root)).not.toContain(SECRET);
    // The choice stays.
    expect(option(drawn, "B").props.accessibilityState).toMatchObject({ selected: true });
    // Try again: the same answer goes once more. While it goes, Try again is gone, and a tap on
    // an option sends nothing.
    const reply = deferred<unknown>();
    gateway.handlers["question.resolve"] = (params) => reply.promise.then(() => take(params));
    await press(one(drawn, "question-try-again"));
    expect(all(drawn, "question-try-again")).toHaveLength(0);
    await press(option(drawn, "A"));
    await settle(() => gateway.calls("question.resolve").length === 2);
    await sleep(20);
    expect(gateway.calls("question.resolve")).toEqual([
      { id: ASKED, answers: { answers: { route: ["Ridge trail"] } } },
      { id: ASKED, answers: { answers: { route: ["Ridge trail"] } } },
    ]);
    reply.resolve(undefined);
    await settle(() => transcript().questions[0]!.status === "answered");
    expect(answers(drawn)).toEqual(["BRidge trail"]);
    client.stop();
  });

  it("a dismissal that failed is what Try again sends again", async () => {
    const { client, gateway, transcript } = await asked([ROUTE]);
    const take = gateway.handlers["question.resolve"]!;
    gateway.handlers["question.resolve"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "Try later" });
    };
    const drawn = await draw(client);
    await press(buttons(drawn, "Dismiss Otto's question")[0]!);
    await settle(() => transcript().questions[0]!.error !== null);
    gateway.handlers["question.resolve"] = take;
    await press(one(drawn, "question-try-again"));
    await settle(() => transcript().questions[0]!.status === "dismissed");
    expect(gateway.calls("question.resolve")).toEqual([
      { id: ASKED, cancel: true },
      { id: ASKED, cancel: true },
    ]);
    client.stop();
  });

  it("a lost connection keeps the choice and says so; Try again while it is down waits, and one the gateway had taken is not answered twice once it is back", async () => {
    const { client, gateway, transcript, open } = await asked([ROUTE]);
    // The gateway takes the answer and the connection drops before its reply.
    gateway.handlers["question.resolve"] = (params) => {
      open.delete((params as { id: string }).id);
      gateway.refuseConnections = true;
      gateway.dropAll();
      return new Promise(() => {});
    };
    const drawn = await draw(client);
    await press(option(drawn, "A"));
    await settle(() => transcript().questions[0]!.error !== null);
    expect(textOf(one(drawn, "question-error"))).toContain("Couldn't send.");
    expect(option(drawn, "A").props.accessibilityState).toMatchObject({ selected: true });
    // Try again while it is down waits for the gateway the card was shown for.
    await press(one(drawn, "question-try-again"));
    expect(textOf(one(drawn, "question-waits"))).toBe(COMPOSER_WORDS.waiting);
    expect(all(drawn, "question-try-again")).toHaveLength(0);
    gateway.refuseConnections = false;
    await settle(
      () =>
        client.state.connection.status === "connected" &&
        transcript().questions[0]!.status !== "pending",
    );
    await sleep(50);
    expect(gateway.calls("question.resolve")).toHaveLength(1);
    expect(all(drawn, "question-card")).toHaveLength(0);
    // Nothing here says how it ended: the reply was lost.
    expect(all(drawn, "question-note").map(textOf)).toEqual([CLOSED_UNKNOWN]);
    client.stop();
  });

  it("a typed answer whose reply was lost goes out once: Try again first reads whether the gateway took it", async () => {
    const { client, gateway, transcript, open } = await asked([ROUTE]);
    gateway.handlers["question.resolve"] = (params) => {
      open.delete((params as { id: string }).id);
      gateway.dropAll();
      return new Promise(() => {});
    };
    const drawn = await draw(client);
    await act(async () => one(drawn, "question-own").props.onChangeText("Coast weekend"));
    // The reconnect's own reads of the list are held, so Try again comes before them.
    const relisted = deferred<void>();
    let holding = true;
    gateway.handlers["question.list"] = async () => {
      if (holding) await relisted.promise;
      return { questions: [...open.values()] };
    };
    await press(one(drawn, "question-send-own"));
    await settle(
      () =>
        transcript().questions[0]!.error !== null &&
        client.state.connection.status === "connected" &&
        client.state.connection.gatewayId === "gateway-test",
    );
    holding = false;
    await press(one(drawn, "question-try-again"));
    await settle(() => transcript().questions[0]!.status === "closed");
    relisted.resolve();
    await sleep(20);
    expect(gateway.calls("question.resolve")).toEqual([
      { id: ASKED, answers: { answers: { route: ["Coast weekend"] } } },
    ]);
    expect(all(drawn, "question-note").map(textOf)).toEqual([CLOSED_UNKNOWN]);
    client.stop();
  });

  it("Try again sends exactly what was pressed; an edit since is a new answer, sent only by its own Send", async () => {
    const { client, gateway, transcript } = await asked([ROUTE]);
    const take = gateway.handlers["question.resolve"]!;
    gateway.handlers["question.resolve"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "Try later" });
    };
    const drawn = await draw(client);
    await act(async () => one(drawn, "question-own").props.onChangeText("Coast"));
    await press(one(drawn, "question-send-own"));
    await settle(() => all(drawn, "question-try-again").length === 1);
    const retry = one(drawn, "question-try-again").props.onPress as (event: unknown) => void;
    // Edited: the failure and its Try again go, and an old Try again sends nothing.
    await act(async () => one(drawn, "question-own").props.onChangeText("Coast weekend"));
    expect(all(drawn, "question-try-again")).toHaveLength(0);
    expect(all(drawn, "question-error")).toHaveLength(0);
    gateway.handlers["question.resolve"] = take;
    await act(async () => retry({ nativeEvent: {} }));
    await sleep(20);
    expect(gateway.calls("question.resolve")).toHaveLength(1);
    await press(one(drawn, "question-send-own"));
    await settle(() => transcript().questions[0]!.status === "answered");
    expect(gateway.calls("question.resolve")).toEqual([
      { id: ASKED, answers: { answers: { route: ["Coast"] } } },
      { id: ASKED, answers: { answers: { route: ["Coast weekend"] } } },
    ]);
    client.stop();
  });

  it("two taps in one render send the first and show it; the second is taken as nothing", async () => {
    const { client, gateway, transcript } = await asked([ROUTE]);
    const reply = deferred<unknown>();
    const take = gateway.handlers["question.resolve"]!;
    gateway.handlers["question.resolve"] = (params) => reply.promise.then(() => take(params));
    const drawn = await draw(client);
    const a = option(drawn, "A").props.onPress as (event: unknown) => void;
    const b = option(drawn, "B").props.onPress as (event: unknown) => void;
    await act(async () => {
      a({ nativeEvent: {} });
      b({ nativeEvent: {} });
    });
    expect(["A", "B"].map((l) => option(drawn, l).props.accessibilityState.selected)).toEqual([
      true,
      false,
    ]);
    expect(drawn.commands.filter((c) => c.type === "answerQuestion")).toHaveLength(1);
    reply.resolve(undefined);
    await settle(() => transcript().questions[0]!.status === "answered");
    expect(answers(drawn)).toEqual(["ALake loop"]);
    client.stop();
  });

  it("a refusal before core marks the card is shown too, with Try again", async () => {
    const { client, gateway, transcript } = await asked([ROUTE]);
    const drawn = await draw(client);
    drawn.runtime.refuse(new Error(`Not taken for ${SECRET}`));
    await press(option(drawn, "B"));
    await settle(() => all(drawn, "question-error").length === 1);
    expect(transcript().questions[0]!.error).toBeNull();
    expect(textOf(one(drawn, "question-error"))).toContain(
      `Couldn't send. Not taken for ${REDACTED}`,
    );
    expect(option(drawn, "B").props.accessibilityState).toMatchObject({ selected: true });
    await press(one(drawn, "question-try-again"));
    await settle(() => transcript().questions[0]!.status === "answered");
    expect(gateway.calls("question.resolve")).toHaveLength(1);
    client.stop();
  });
});

describe("an answer belongs to the gateway its card was shown for (F-113)", () => {
  it("pressed while the connection is down, it waits, and never goes to another gateway that answers with the same task and question; that gateway's card has its own answer", async () => {
    const { client, gateway, transcript } = await asked([ROUTE]);
    const drawn = await draw(client);
    gateway.refuseConnections = true;
    gateway.dropAll();
    await settle(() => client.state.connection.status !== "connected");
    await act(async () => one(drawn, "question-own").props.onChangeText("Coast weekend"));
    await press(one(drawn, "question-send-own"));
    expect(textOf(one(drawn, "question-waits"))).toBe(COMPOSER_WORDS.waiting);
    // Another gateway answers at the same address, with the same task and question.
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-b" });
    gateway.refuseConnections = false;
    await settle(
      () =>
        client.state.connection.gatewayId === "gateway-b" &&
        transcript().status === "ready" &&
        transcript().questions[0]?.status === "pending",
    );
    await sleep(50);
    expect(gateway.calls("question.resolve")).toEqual([]);
    expect(one(drawn, "question-own").props.value).toBe("");
    expect(all(drawn, "question-waits")).toHaveLength(0);
    // Back on the first gateway, what was pressed for it goes there.
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-test" });
    gateway.dropAll();
    await settle(() => transcript().questions[0]?.status === "answered");
    expect(gateway.calls("question.resolve")).toEqual([
      { id: ASKED, answers: { answers: { route: ["Coast weekend"] } } },
    ]);
    client.stop();
  });

  it("in one chat, the card and the composer wait for the same gateway, in the composer's words: another at the same address takes neither", async () => {
    const { client, gateway, transcript } = await asked([ROUTE]);
    const drawn = await draw(client);
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-b" });
    gateway.dropAll();
    await settle(
      () =>
        client.state.connection.gatewayId === "gateway-b" &&
        client.state.discovery.tasksRead?.gatewayId === "gateway-b" &&
        transcript().questions[0]?.status === "pending",
    );
    await press(option(drawn, "A"));
    await act(async () => one(drawn, "composer-field").props.onChangeText("Pick the shortest"));
    await press(one(drawn, "send"));
    expect(textOf(one(drawn, "question-waits"))).toBe(COMPOSER_WORDS.elsewhere);
    expect(textOf(one(drawn, "composer-waits"))).toBe(COMPOSER_WORDS.elsewhere);
    // The choice stays, and can still be changed.
    expect(option(drawn, "A").props.accessibilityState).toMatchObject({
      selected: true,
      disabled: false,
    });
    await sleep(50);
    expect(gateway.calls("question.resolve")).toEqual([]);
    expect(gateway.calls("chat.send")).toEqual([]);
    client.stop();
  });

  it("a press that waits sends nothing once the connection no longer answers, and no longer waits", async () => {
    const { client, gateway, transcript } = await asked([ROUTE]);
    let answers = true;
    const drawn = await draw(client, {
      state: (state) =>
        answers ? state : { ...state, connection: { ...state.connection, canAnswer: false } },
    });
    gateway.refuseConnections = true;
    gateway.dropAll();
    await settle(() => client.state.connection.status !== "connected");
    await act(async () => one(drawn, "question-own").props.onChangeText("Coast weekend"));
    await press(one(drawn, "question-send-own"));
    expect(textOf(one(drawn, "question-waits"))).toBe(COMPOSER_WORDS.waiting);
    answers = false;
    gateway.refuseConnections = false;
    await settle(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.gatewayId === "gateway-test" &&
        transcript().status === "ready",
    );
    await act(() => sleep(50));
    expect(gateway.calls("question.resolve")).toEqual([]);
    expect(all(drawn, "question-waits")).toHaveLength(0);
    // It no longer waits: answering again later, the old press doesn't go by itself.
    answers = true;
    gateway.dropAll();
    await settle(
      () => client.state.connection.status === "connected" && transcript().status === "ready",
    );
    await act(() => sleep(50));
    expect(gateway.calls("question.resolve")).toEqual([]);
    client.stop();
  });

  it("while the gateway says who it is, a press waits with the composer's words and Retry, and goes once it has", async () => {
    const { client, gateway, transcript } = await asked([ROUTE]);
    const drawn = await draw(client);
    const named = deferred<void>();
    gateway.handlers["gateway.identity.get"] = async () => {
      await named.promise;
      return { deviceId: "gateway-test" };
    };
    gateway.dropAll();
    await settle(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.gatewayId === null,
    );
    await press(option(drawn, "B"));
    expect(textOf(one(drawn, "question-waits"))).toContain(COMPOSER_WORDS.naming);
    expect(one(drawn, "question-retry").props.accessibilityRole).toBe("button");
    expect(gateway.calls("question.resolve")).toEqual([]);
    named.resolve();
    await settle(() => transcript().questions[0]?.status === "answered");
    expect(gateway.calls("question.resolve")).toEqual([
      { id: ASKED, answers: { answers: { route: ["Ridge trail"] } } },
    ]);
    client.stop();
  });

  it("an edit while a press waits keeps the field open and drops the press: nothing goes", async () => {
    const { client, gateway } = await asked([ROUTE]);
    const drawn = await draw(client);
    gateway.refuseConnections = true;
    gateway.dropAll();
    await settle(() => client.state.connection.status !== "connected");
    await act(async () => one(drawn, "question-own").props.onChangeText("Coast"));
    await press(one(drawn, "question-send-own"));
    expect(textOf(one(drawn, "question-waits"))).toBe(COMPOSER_WORDS.waiting);
    expect(one(drawn, "question-own").props.editable).toBe(true);
    await act(async () => one(drawn, "question-own").props.onChangeText("Coast weekend"));
    expect(all(drawn, "question-waits")).toHaveLength(0);
    gateway.refuseConnections = false;
    await settle(
      () =>
        client.state.connection.status === "connected" &&
        client.state.discovery.tasksRead?.gatewayId === "gateway-test",
    );
    await sleep(50);
    expect(gateway.calls("question.resolve")).toEqual([]);
    expect(one(drawn, "question-own").props.value).toBe("Coast weekend");
    client.stop();
  });

  it("on a card of several answers, a change while Send answer waits drops the press too", async () => {
    const { client, gateway } = await asked([PACKING]);
    const drawn = await draw(client);
    gateway.refuseConnections = true;
    gateway.dropAll();
    await settle(() => client.state.connection.status !== "connected");
    await press(option(drawn, "A"));
    await press(one(drawn, "question-send"));
    expect(textOf(one(drawn, "question-waits"))).toBe(COMPOSER_WORDS.waiting);
    await press(option(drawn, "D"));
    expect(all(drawn, "question-waits")).toHaveLength(0);
    gateway.refuseConnections = false;
    await settle(
      () =>
        client.state.connection.status === "connected" &&
        client.state.discovery.tasksRead?.gatewayId === "gateway-test",
    );
    await sleep(50);
    expect(gateway.calls("question.resolve")).toEqual([]);
    expect(["A", "D"].map((l) => option(drawn, l).props.accessibilityState.selected)).toEqual([
      true,
      true,
    ]);
    client.stop();
  });

  it("a press that waits goes nothing once the chat is left; the choice stays", async () => {
    const { client, gateway } = await asked([ROUTE]);
    const first = await draw(client);
    gateway.refuseConnections = true;
    gateway.dropAll();
    await settle(() => client.state.connection.status !== "connected");
    await press(option(first, "C"));
    expect(all(first, "question-waits")).toHaveLength(1);
    await act(async () => first.renderer.unmount());
    gateway.refuseConnections = false;
    await settle(
      () =>
        client.state.connection.status === "connected" &&
        client.state.discovery.tasksRead?.gatewayId === "gateway-test",
    );
    const again = await draw(client, { runtime: first.runtime });
    await sleep(50);
    expect(again.commands.filter((command) => command.type === "answerQuestion")).toEqual([]);
    expect(gateway.calls("question.resolve")).toEqual([]);
    expect(option(again, "C").props.accessibilityState).toMatchObject({ selected: true });
    expect(all(again, "question-waits")).toHaveLength(0);
    client.stop();
  });

  it("a press from a render of the first gateway, made once another is connected, sends nothing and leaves the other's card as it is", async () => {
    const { client, gateway, transcript } = await asked([ROUTE]);
    const drawn = await draw(client);
    const late = option(drawn, "A").props.onPress as (event: unknown) => void;
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-b" });
    gateway.dropAll();
    await settle(
      () =>
        client.state.connection.gatewayId === "gateway-b" &&
        transcript().questions[0]?.status === "pending",
    );
    await act(async () => late({ nativeEvent: {} }));
    await sleep(50);
    expect(gateway.calls("question.resolve")).toEqual([]);
    expect(transcript().questions[0]).toMatchObject({ submitting: false, error: null });
    expect(option(drawn, "A").props.accessibilityState).toMatchObject({ selected: false });
    expect(all(drawn, "question-error")).toHaveLength(0);
    client.stop();
  });
});

describe("leaving the chat (F-113, F-303)", () => {
  it("keeps what was typed while the question is open, and sends nothing by itself", async () => {
    const { client, gateway, transcript } = await asked([ROUTE]);
    const first = await draw(client);
    await act(async () => one(first, "question-own").props.onChangeText("Coast weekend"));
    await act(async () => first.renderer.unmount());
    const again = await draw(client, { runtime: first.runtime });
    expect(one(again, "question-own").props.value).toBe("Coast weekend");
    await sleep(20);
    expect(gateway.calls("question.resolve")).toEqual([]);
    await press(one(again, "question-send-own"));
    await settle(() => transcript().questions[0]!.status === "answered");
    await act(async () => again.renderer.unmount());
    // Answered, nothing of it is kept.
    const key = questionKey(draftKey(client.state.connection, KEY), ASKED);
    expect(first.runtime.runtime.questions.get(key)).toMatchObject({ choices: {}, attempt: null });
    client.stop();
  });

  it("keeps a refusal's Try again, which sends the same answer", async () => {
    const { client, gateway, transcript } = await asked([ROUTE]);
    const take = gateway.handlers["question.resolve"]!;
    gateway.handlers["question.resolve"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "Try later" });
    };
    const first = await draw(client);
    await press(option(first, "B"));
    await settle(() => all(first, "question-try-again").length === 1);
    await act(async () => first.renderer.unmount());
    gateway.handlers["question.resolve"] = take;
    const again = await draw(client, { runtime: first.runtime });
    expect(option(again, "B").props.accessibilityState).toMatchObject({ selected: true });
    await press(one(again, "question-try-again"));
    await settle(() => transcript().questions[0]!.status === "answered");
    expect(gateway.calls("question.resolve")).toEqual([
      { id: ASKED, answers: { answers: { route: ["Ridge trail"] } } },
      { id: ASKED, answers: { answers: { route: ["Ridge trail"] } } },
    ]);
    client.stop();
  });
});

describe("a card no longer in the chat", () => {
  it("takes no press: one made after the chat was left sends nothing", async () => {
    const { client, gateway } = await asked([ROUTE]);
    const drawn = await draw(client);
    const late = option(drawn, "A").props.onPress as (event: unknown) => void;
    await act(async () => drawn.renderer.unmount());
    await act(async () => late({ nativeEvent: {} }));
    await sleep(20);
    expect(drawn.commands.filter((c) => c.type === "answerQuestion")).toEqual([]);
    expect(gateway.calls("question.resolve")).toEqual([]);
    client.stop();
  });
});

describe("the keyboard (F-303)", () => {
  it("a card's own field with the focus is brought above the keyboard once it takes room, Send with it", async () => {
    scroll.scrollTo.mockClear();
    const { client } = await asked([ROUTE]);
    const drawn = await draw(client);
    const scroller = one(drawn, "transcript");
    await act(async () => scroller.props.onLayout(layout(0, 700)));
    await act(async () => one(drawn, "question-own").props.onFocus());
    expect(scroll.scrollTo).not.toHaveBeenCalled();
    // The keyboard takes room: the chat is 400 points tall, the field's row ends at 520.
    windowed.field = [0, 472, 390, 48];
    await act(async () => scroller.props.onLayout(layout(0, 400)));
    expect(scroll.scrollTo).toHaveBeenLastCalledWith({
      y: 520 + S["space-2"] - 400,
      animated: true,
    });
    // Without the focus, nothing moves.
    scroll.scrollTo.mockClear();
    await act(async () => one(drawn, "question-own").props.onBlur());
    await act(async () => scroller.props.onLayout(layout(0, 380)));
    expect(scroll.scrollTo).not.toHaveBeenCalled();
    client.stop();
  });
});

describe("while a question is open (F-292)", () => {
  it("F-292: the chat's line says Waiting for you in the warning colour, and the running phrase once answered", async () => {
    const { client, transcript } = await asked([ROUTE]);
    const drawn = await draw(client);
    const line = one(drawn, "running-text");
    expect(textOf(line)).toBe("Waiting for you");
    expect(colourOf(line)).toBe(LIGHT.warn);
    await press(option(drawn, "A"));
    await settle(() => transcript().questions[0]!.status === "answered");
    expect(textOf(one(drawn, "running-text"))).not.toBe("Waiting for you");
    expect(colourOf(one(drawn, "running-text"))).toBe(LIGHT["text-muted"]);
    client.stop();
  });

  it("says Answer above only while the card is for this chat's gateway: with another named at its address, the computer", async () => {
    const { client, gateway } = await asked([ROUTE]);
    const drawn = await draw(client);
    expect(one(drawn, "composer-field").props.placeholder).toBe("Answer above, or ask Otto");
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "another-gateway" });
    gateway.dropAll();
    await settle(() => client.state.connection.gatewayId === "another-gateway");
    await act(() => sleep(20));
    expect(one(drawn, "composer-field").props.placeholder).toBe(
      "Answer on your computer, or ask Otto",
    );
    client.stop();
  });

  it("a message sent while the question is open is held, shows as held, and goes once it is answered", async () => {
    const { client, gateway, transcript } = await asked([ROUTE]);
    const drawn = await draw(client);
    // The composer and the held message point at the card, which this phone can answer.
    expect(one(drawn, "composer-field").props.placeholder).toBe("Answer above, or ask Otto");
    await act(async () => one(drawn, "composer-field").props.onChangeText("Pick the shortest"));
    await press(one(drawn, "send"));
    expect(transcript().outbox[0]).toMatchObject({ status: "held" });
    expect(all(drawn, "outgoing-caption").map(textOf)).toEqual(["Held until you answer"]);
    expect(all(drawn, "outgoing-reason").map(textOf)).toEqual(["Answer the question above."]);
    expect(native.announced).toContain("Held until you answer. Answer the question above.");

    await sleep(20);
    expect(gateway.calls("chat.send")).toEqual([]);
    await press(option(drawn, "C"));
    await settle(() => gateway.calls("chat.send").length === 1);
    expect(gateway.calls("chat.send")[0]).toMatchObject({ message: "Pick the shortest" });
    // VoiceOver never pointed at the computer while the card was here to answer.
    expect(native.announced.filter((said) => said.includes("on your computer"))).toEqual([]);
    client.stop();
  });
});

describe("opening a task that waits for an answer", () => {
  /**
   * The chat 600 points tall over 3,000 of content, with the card 1,500 down the rows; `then`
   * runs in the same moment, before the next frame.
   */
  async function laidOut(drawn: Drawn, card = 1_500, then = () => {}) {
    const scroller = one(drawn, "transcript");
    const row = laidOutAbove(
      drawn.renderer.root.find(
        (node) => isHost(node) && ["question-card", "question-folded"].includes(node.props.testID),
      ),
    );
    const body = laidOutAbove(row);
    await act(async () => {
      scroller.props.onLayout(layout(0, 600));
      scroller.props.onContentSizeChange(390, 3_000);
      body.props.onLayout(layout(60, 2_900));
      row.props.onLayout(layout(card, 300));
      then();
    });
    await act(() => sleep(5));
    return { scroller, row, body };
  }
  const moves = () => scroll.scrollTo.mock.calls.map(([to]) => to as { y: number });

  it("brings its card into view once, under the header band", async () => {
    scroll.scrollTo.mockClear();
    const { client } = await asked([ROUTE]);
    const drawn = await draw(client, { task: WAITING });
    const headerHeight = 124;
    await act(async () => {
      one(drawn, "chat-header-overlay").props.onLayout(layout(0, headerHeight));
    });
    const { scroller, row } = await laidOut(drawn);
    expect(moves()).toEqual([
      { y: 60 + 1_500 - headerHeight - CHAT_HEADER_FADE - S["space-2"], animated: false },
    ]);
    // Laid out again, or the content grown: it stays where the reader is.
    await act(async () => {
      row.props.onLayout(layout(1_520, 340));
      scroller.props.onContentSizeChange(390, 3_400);
    });
    await act(() => sleep(5));
    expect(moves()).toHaveLength(1);
    client.stop();
  });

  it("goes no further than the end of the content", async () => {
    scroll.scrollTo.mockClear();
    const { client } = await asked([ROUTE]);
    const drawn = await draw(client, { task: WAITING });
    await laidOut(drawn, 2_800);
    expect(moves()).toEqual([{ y: 3_000 - 600, animated: false }]);
    client.stop();
  });

  it("never moves the conversation once the reader has scrolled", async () => {
    scroll.scrollTo.mockClear();
    const { client } = await asked([ROUTE]);
    const drawn = await draw(client, { task: WAITING });
    await act(async () => one(drawn, "transcript").props.onScrollBeginDrag());
    await laidOut(drawn);
    expect(moves()).toEqual([]);
    client.stop();
  });

  it("a drag between the card's layout and the next frame keeps the conversation where the reader took it", async () => {
    scroll.scrollTo.mockClear();
    const { client } = await asked([ROUTE]);
    const drawn = await draw(client, { task: WAITING });
    await laidOut(drawn, 1_500, () => one(drawn, "transcript").props.onScrollBeginDrag());
    expect(moves()).toEqual([]);
    client.stop();
  });

  it("a question that comes while the chat is open moves nothing", async () => {
    scroll.scrollTo.mockClear();
    const opened = await openTask();
    live.clients.push(opened.client);
    const gateway = asking(opened.gateway);
    const drawn = await draw(opened.client);
    gateway.ask(record([ROUTE]));
    await settle(() => opened.transcript().questions.length === 1);
    await laidOut(drawn);
    expect(moves()).toEqual([]);
    opened.client.stop();
  });
});

describe("a connection that can't answer", () => {
  it("one that writes but lost the scope answering needs shows the card in full without its controls, and the access line in the card asks for it", async () => {
    const { client, gateway, transcript } = await asked([ROUTE]);
    gateway.handlers["question.resolve"] = () => {
      throw new GatewayError({
        code: "FORBIDDEN",
        message: "missing scope: operator.questions",
        details: { code: "MISSING_SCOPE", missingScope: "operator.questions" },
      });
    };
    const drawn = await draw(client);
    await press(option(drawn, "A"));
    await settle(
      () => !client.state.connection.canAnswer && !transcript().questions[0]!.submitting,
    );
    expect(client.state.connection.canWrite).toBe(true);
    // In full: the question and every option, each unavailable.
    expect(textOf(one(drawn, "question-title"))).toBe("Which route should I plan for Saturday?");
    expect(["A", "B", "C"].map((l) => option(drawn, l).props.accessibilityState.disabled)).toEqual([
      true,
      true,
      true,
    ]);
    expect(buttons(drawn, "Dismiss Otto's question")).toHaveLength(0);
    expect(all(drawn, "question-own")).toHaveLength(0);
    expect(all(drawn, "question-try-again")).toHaveLength(0);
    // The composer keeps its place; the way to answer is in the card.
    expect(all(drawn, "composer-field")).toHaveLength(1);
    expect(one(drawn, "question-access").props.accessibilityLabel).toBe(
      "You can read this question but not answer it from this device.",
    );
    const asks: unknown[] = [];
    gateway.handlers["device.scopes.requestUpgrade"] = (params) => {
      asks.push(params);
      return { requestId: "up-1" };
    };
    gateway.handlers["device.scopes.waitUpgrade"] = () => new Promise(() => {});
    const before = drawn.commands.length;
    await press(one(drawn, "question-access-ask"));
    expect(drawn.commands.slice(before).filter((c) => c.type === "requestAccess")).toHaveLength(1);
    // One request, for the interactive tier, which holds what answering needs.
    await settle(() => asks.length === 1);
    expect(asks[0]).toMatchObject({ scopes: expect.arrayContaining(["operator.questions"]) });
    // Tapping an option sends nothing.
    await press(option(drawn, "B"));
    await sleep(20);
    expect(gateway.calls("question.resolve")).toHaveLength(1);
    client.stop();
  });

  it("on a read-only connection the card shows in full with the read-only note, and the line at the foot of the chat is the way to get access", async () => {
    const { client } = await asked([ROUTE]);
    const drawn = await draw(client, {
      state: (state) => ({
        ...state,
        connection: {
          ...state.connection,
          scopes: [READ_SCOPE],
          canWrite: false,
          canAnswer: false,
          canApprove: false,
        },
      }),
    });
    expect(all(drawn, "question-option-C")).toHaveLength(1);
    expect(textOf(one(drawn, "question-read-only"))).toBe(
      "You can read this question but not answer it from this device.",
    );
    expect(all(drawn, "question-access")).toHaveLength(0);
    expect(all(drawn, "question-own")).toHaveLength(0);
    expect(all(drawn, "composer-field")).toHaveLength(0);
    expect(buttons(drawn, "Request access")).toHaveLength(1);
    expect(one(drawn, "read-only-ask")).toBeDefined();
    client.stop();
  });

  /**
   * A task open on a gateway that sends this connection no questions, as a live one does without
   * `operator.questions`: no `question.requested`, and this connection asks for no list.
   * Otto's run calls ask_user, whose tool events every connection that reads gets.
   */
  async function withheld(held: readonly string[]) {
    const opened = await openTask({ held });
    live.clients.push(opened.client);
    const { gateway } = opened;
    gateway.emit("agent", agentEvent(RUN, 1, "lifecycle", { phase: "start" }));
    gateway.emit(
      "agent",
      agentEvent(RUN, 2, "tool", {
        phase: "start",
        name: "ask_user",
        toolCallId: "call_ask",
        args: { questions: [{ ...ROUTE, question: `${ROUTE.question} ${SECRET}` }] },
      }),
    );
    await until(() => opened.transcript().runs.some((run) => run.steps.length > 0));
    return opened;
  }

  it("on a read-only connection the gateway sends no question: the open call's line says what it asks and that it can't be answered here, and the line at the foot asks for access", async () => {
    const { client, gateway, transcript } = await withheld([READ_SCOPE]);
    const drawn = await draw(client);
    expect(transcript().questions).toEqual([]);
    expect(gateway.calls("question.list")).toEqual([]);
    expect(all(drawn, "question-card")).toHaveLength(0);
    const line = one(drawn, "question-asked-line");
    expect(textOf(one(drawn, "question-asked-text"))).toBe(`${ROUTE.question} ${REDACTED}`);
    expect(textOf(one(drawn, "question-asked-note"))).toBe(
      "This device can't answer it on a read-only connection.",
    );
    expect(line.props).toMatchObject({
      accessible: true,
      accessibilityLabel: `Asking you a question. ${ROUTE.question} ${REDACTED}. This device can't answer it on a read-only connection.`,
    });
    expect(textOf(drawn.renderer.root)).not.toContain(SECRET);
    // One way to more access: the line at the foot.
    expect(all(drawn, "question-access")).toHaveLength(0);
    expect(buttons(drawn, "Request access")).toHaveLength(1);
    expect(one(drawn, "read-only-ask")).toBeDefined();
    expect(gateway.calls("question.resolve")).toEqual([]);
    client.stop();
  });

  it("on one that writes without question access, the call's line has the access line for answering", async () => {
    const { client, gateway } = await withheld([READ_SCOPE, WRITE_SCOPE]);
    const drawn = await draw(client);
    expect(all(drawn, "question-card")).toHaveLength(0);
    expect(gateway.calls("question.list")).toEqual([]);
    expect(one(drawn, "question-asked")).toBeDefined();
    expect(all(drawn, "question-asked-note")).toHaveLength(0);
    expect(one(drawn, "question-access").props.accessibilityLabel).toBe(
      "You can read this question but not answer it from this device.",
    );
    expect(all(drawn, "composer-field")).toHaveLength(1);
    client.stop();
  });

  it("a connection paired to write without question access never shows answer controls", async () => {
    const { client } = await asked([ROUTE], { held: [READ_SCOPE, WRITE_SCOPE] });
    const drawn = await draw(client);
    for (const id of ["question-option-A", "question-option-B"])
      expect(one(drawn, id).props.accessibilityState).toMatchObject({ disabled: true });
    expect(all(drawn, "question-dismiss")).toHaveLength(0);
    expect(one(drawn, "question-access")).toBeDefined();
    client.stop();
  });
});

describe("at the largest text size, in dark and in the iPhone Duo's narrow pane", () => {
  it("nothing in the card is cut: rows grow with their text, nothing has a fixed width, and every target is 44 points", async () => {
    native.window = { width: CHAT_MIN, height: 844, fontScale: 3.12, scale: 3 };
    const { client } = await asked([PACKING]);
    const drawn = await draw(client);
    const card = one(drawn, "question-card");
    expect(card.props.style).toMatchObject({ width: "100%", maxWidth: 640 });
    // No text is cut to a number of lines.
    expect(card.findAll((node) => drawnAs(node, "Text") && node.props.numberOfLines)).toEqual([]);
    for (const letter of ["A", "B", "C", "D"]) {
      const style = option(drawn, letter).props.style({ pressed: false });
      expect(style.minHeight, letter).toBe(52);
      expect(style.height, letter).toBeUndefined();
      // The letter's tile grows with the letter.
      const tile = option(drawn, letter).findAll((node) => drawnAs(node, "View"))[0]!;
      expect(tile.props.style).toMatchObject({ minWidth: 24, minHeight: 24 });
      expect(tile.props.style.width).toBeUndefined();
    }
    const dismiss = one(drawn, "question-dismiss");
    const box = dismiss.props.style({ pressed: false });
    expect(box.width + 2 * (dismiss.props.hitSlop as number)).toBeGreaterThanOrEqual(44);
    expect(one(drawn, "question-send").props.style({ pressed: false })).toEqual(
      expect.arrayContaining([expect.objectContaining({ minHeight: 48, alignSelf: "stretch" })]),
    );
    client.stop();
  });

  it("in dark, the card, its options and a chosen letter take the dark palette", async () => {
    const { client } = await asked([PACKING]);
    const drawn = await draw(client, { dark: true });
    expect(one(drawn, "question-card").props.style.backgroundColor).toBe(DARK["bg-bubble"]);
    await press(option(drawn, "B"));
    const tile = option(drawn, "B").findAll((node) => drawnAs(node, "View"))[0]!;
    expect(tile.props.style.backgroundColor).toBe(DARK["bg-inverse"]);
    expect(colourOf(tile.findAll((node) => drawnAs(node, "Text"))[0]!)).toBe(DARK["text-inverse"]);
    expect(colourOf(one(drawn, "question-hint"))).toBe(DARK["text-muted"]);
    client.stop();
  });
});

describe("a task's files on iPhone", () => {
  const note = {
    path: `notes/${SECRET}/trail.txt`,
    workspacePath: `notes/${SECRET}/trail.txt`,
    name: `trail-${SECRET}.txt`,
    kind: "modified",
    size: 45,
    updatedAtMs: 2,
  };
  const read = { ...note, path: "guide.md", name: "guide.md", kind: "read" };
  const content = `Café 🗺️\r\n${SECRET}\n`;
  const listed = { root: "/workspace", files: [note, read] };
  const answer = (text = content) => ({
    file: { ...note, content: text, previewKind: "text", mimeType: "text/plain" },
  });

  async function setup(screen: Screen = {}) {
    const { gateway, client } = await openTask({ held: [READ_SCOPE] });
    live.clients.push(client);
    await until(() => client.state.discovery.tasksRead?.gatewayId != null);
    gateway.handlers["sessions.files.list"] = () => listed;
    gateway.handlers["sessions.files.get"] = () => answer();
    const task = client.state.tasksByBot.otto?.find((row) => row.key === KEY) ?? TASK;
    const drawn = await draw(client, { dark: true, task, ...screen });
    return { gateway, client, drawn };
  }
  const details = (drawn: Drawn) => one(drawn, "task-info-details");
  const noteRow = (drawn: Drawn) =>
    all(drawn, "task-file-row").find((node) =>
      String(node.props.accessibilityLabel).startsWith(`trail-${REDACTED}.txt`),
    );
  async function rendered(check: () => boolean) {
    await vi.waitFor(
      async () => {
        await act(() => sleep(10));
        expect(check()).toBe(true);
      },
      { timeout: 3000 },
    );
  }
  const open = async (drawn: Drawn) => {
    const more = one(drawn, "chat-more");
    await act(async () =>
      more.props.onChoose({ nativeEvent: { id: "details", offer: more.props.menu.offer } }),
    );
  };
  const back = (drawn: Drawn, to: string) => press(buttons(drawn, `Back to ${to}`)[0]!);

  it("F-622: closing Task details returns focus to More in the system bar", async () => {
    const focused = vi.fn();
    const { drawn } = await setup({
      shape: {
        width: 459,
        height: 667,
        hasHinge: true,
        sizeClass: "compact",
        verticalBarEdge: "right",
        nativeBar: true,
        safeArea: { top: 0, bottom: 34, left: 0, right: 82 },
        regions: [],
      },
      BarView: (props) => {
        if (props.focusItem) focused(props.focusItem);
        return createElement("NativeBar", { ...props, testID: "native-bar" });
      },
    });
    const barPress = (id: string) =>
      act(async () => one(drawn, "native-bar").props.onItemPress({ nativeEvent: { id } }));
    const bar = one(drawn, "native-bar");
    const more = (bar.props.items as BarProps["items"]).find((item) => item.id === "chat-more")!;
    await act(async () =>
      bar.props.onItemPress({
        nativeEvent: { id: more.id, choice: { id: "details", offer: more.menu!.offer } },
      }),
    );
    expect(one(drawn, "task-info")).toBeDefined();
    await barPress("back");
    expect(all(drawn, "task-info")).toHaveLength(0);
    expect(focused).toHaveBeenCalledExactlyOnceWith("chat-more");
  });

  it("F-618: swipes from the reader through its folders and info to chat without reading or focusing previews", async () => {
    const onRead = vi.fn();
    const { drawn, gateway } = await setup({ swipe: true, onRead });
    gateway.handlers["agents.workspace.list"] = (params) => ({
      entries:
        (params as { path?: string }).path === "notes"
          ? [{ ...note, path: "notes/trail.txt", name: "trail.txt" }]
          : [{ name: "notes", path: "notes", kind: "directory" }],
    });
    gateway.handlers["agents.workspace.get"] = () => answer();
    await open(drawn);
    await rendered(() => !!noteRow(drawn));
    const workspace = one(drawn, "task-folder-row");
    await press(workspace);
    await rendered(() => all(drawn, "task-folder-row").length === 1);
    await press(one(drawn, "task-folder-row"));
    await rendered(() => all(drawn, "task-file-row").length === 1);
    await press(one(drawn, "task-file-row"));
    await rendered(() => all(drawn, "task-file-text").length === 1);

    const drag = async () => {
      const commands = drawn.commands.length;
      const focused = native.focused.length;
      const read = onRead.mock.calls.length;
      const swipe = await startSwipe(swipeHandlers(drawn.renderer.root)[0]!);
      expect(swipe.captured).toBe(true);
      await swipe.move(240, 300);
      expect(drawn.commands).toHaveLength(commands);
      expect(native.focused).toHaveLength(focused);
      expect(onRead).toHaveBeenCalledTimes(read);
      expect(native.gatewayRead.mock.lastCall?.[2]).toBe(false);
      return swipe;
    };

    const short = await drag();
    await short.release(35);
    expect(one(drawn, "task-file-preview")).toBeDefined();
    const reader = await drag();
    expect(textOf(drawn.renderer.root)).toContain("trail.txt");
    await reader.release(240);
    expect(one(drawn, "task-folder")).toBeDefined();
    await (await drag()).release(240);
    expect(textOf(one(drawn, "task-folder"))).toContain("Otto's workspace");
    await (await drag()).release(240);
    expect(details(drawn)).toBeDefined();
    await (await drag()).release(240);
    expect(all(drawn, "task-info")).toHaveLength(0);
    expect(one(drawn, "transcript")).toBeDefined();
    await rendered(() => native.focused.includes("chat-more"));
    expect(native.gatewayRead.mock.lastCall?.[2]).toBe(true);
  });

  it("F-322: removes direction controls from file names and displayed paths without changing the gateway path", async () => {
    const { drawn, gateway } = await setup();
    const path = "reports/notes\u202etxt.exe";
    const fileFacts = { ...note, path, workspacePath: path, name: "notes\u202etxt.exe" };
    gateway.handlers["sessions.files.list"] = () => ({ files: [fileFacts] });
    gateway.handlers["sessions.files.get"] = () => ({
      file: { ...answer().file, ...fileFacts },
    });
    await open(drawn);
    await rendered(() => all(drawn, "task-file-row").length === 1);
    const file = one(drawn, "task-file-row");
    expect(file.props.accessibilityLabel).toContain("notestxt.exe");
    expect(textOf(file)).not.toContain("\u202e");
    await press(file);
    await rendered(() => gateway.calls("sessions.files.get").length === 1);
    expect(gateway.calls("sessions.files.get")[0]).toMatchObject({ path });
    await rendered(() => all(drawn, "task-file-text").length === 1);
    const preview = textOf(one(drawn, "task-file-preview"));
    expect(preview).toContain("reports/notestxt.exe");
    expect(preview).not.toContain("\u202e");
  });

  it.each([true, false])(
    "F-450: task info freezes the chat at the reader's place if following was %s",
    async (following) => {
      const { drawn } = await setup();
      const transcript = () => one(drawn, "transcript");
      await act(async () => {
        transcript().props.onLayout({ nativeEvent: { layout: { width: 390, height: 700 } } });
        transcript().props.onContentSizeChange(390, 1000);
        transcript().props.onScroll({
          nativeEvent: {
            contentOffset: { y: following ? 300 : 50 },
            contentSize: { height: 1000 },
            layoutMeasurement: { height: 700 },
          },
        });
      });
      await open(drawn);
      scroll.scrollToEnd.mockClear();
      await act(async () => transcript().props.onContentSizeChange(390, 1200));
      expect(scroll.scrollToEnd).not.toHaveBeenCalled();
      await back(drawn, "chat");
      expect(scroll.scrollToEnd).not.toHaveBeenCalled();
    },
  );

  it("F-322 F-446: opens task info on a read-only connection, lists both groups, and browses and sorts workspace folders", async () => {
    native.window = { width: 350, height: 640, fontScale: 2, scale: 3 };
    const { drawn, gateway } = await setup();
    gateway.handlers["agents.workspace.list"] = (params) => ({
      entries:
        (params as { path?: string }).path === "notes"
          ? [
              { ...note, name: "a.txt", path: "notes/a.txt" },
              { ...note, name: "z.txt", path: "notes/z.txt", updatedAtMs: 5 },
            ]
          : [{ name: "notes", path: "notes", kind: "directory" }],
    });
    expect(gateway.calls("sessions.files.list")).toEqual([]);
    expect(one(drawn, "chat-more").props).toMatchObject({
      accessibilityRole: "button",
      accessibilityLabel: "More chat actions",
    });
    await open(drawn);
    await rendered(() => !!noteRow(drawn));
    expect(one(drawn, "task-info").props).toMatchObject({
      accessibilityViewIsModal: true,
      style: { position: "absolute" },
    });
    expect(textOf(details(drawn))).toContain("Last activity");
    expect(textOf(details(drawn))).toMatch(/Changed.*trail.*Read.*guide/);
    expect(noteRow(drawn)!.props.accessibilityLabel).toContain("45 B");
    expect(textOf(details(drawn))).not.toContain(SECRET);
    expect(gateway.calls("sessions.files.get")).toEqual([]);
    expect(gateway.calls("agents.workspace.list")).toEqual([]);
    await press(one(drawn, "task-folder-row"));
    await rendered(() => all(drawn, "task-folder-row").length === 1);
    await press(one(drawn, "task-folder-row"));
    await rendered(() => all(drawn, "task-file-row").length === 2);
    expect(all(drawn, "task-file-row").map(textOf).join()).toMatch(/^a\.txt.*,z\.txt/);
    await press(buttons(drawn, "Sort: Name")[0]!);
    const sort = native.sheet.at(-1)!;
    await act(async () => sort.choose(sort.options.indexOf("Modified, newest first")));
    expect(all(drawn, "task-file-row").map(textOf).join()).toMatch(/^z\.txt.*,a\.txt/);
    expect(gateway.calls("agents.workspace.get")).toEqual([]);
    await back(drawn, "Otto's workspace");
    await rendered(() => all(drawn, "task-folder-row").length === 1);
    await back(drawn, "this task's files");
    expect(noteRow(drawn)).toBeDefined();
  });

  it("F-320 F-449: replaces failed lists and previews on retry and shows why an unsupported file has no share actions", async () => {
    const { drawn, gateway } = await setup();
    gateway.handlers["sessions.files.list"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: SECRET });
    };
    await open(drawn);
    await rendered(() => all(drawn, "task-files-error").length === 1);
    expect(textOf(one(drawn, "task-files-error"))).not.toContain(SECRET);
    gateway.handlers["sessions.files.list"] = () => listed;
    await press(buttons(drawn, "Try again")[0]!);
    await rendered(() => !!noteRow(drawn));
    expect(all(drawn, "task-files-error")).toHaveLength(0);
    gateway.handlers["sessions.files.get"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: SECRET });
    };
    await press(noteRow(drawn)!);
    await rendered(() => all(drawn, "task-files-error").length === 1);
    expect(textOf(one(drawn, "task-files-error"))).not.toContain(SECRET);
    gateway.handlers["sessions.files.get"] = () => ({
      file: { ...note, mimeType: "application/pdf", previewKind: "unsupported" },
    });
    await press(buttons(drawn, "Try again")[0]!);
    await rendered(() => textOf(one(drawn, "task-file-preview")).includes("application/pdf"));
    expect(all(drawn, "task-files-error")).toHaveLength(0);
    expect(textOf(one(drawn, "task-file-preview"))).toContain("45 B");
    expect(textOf(one(drawn, "task-file-preview"))).toContain("None of the gateway's file readers");
    expect(buttons(drawn, "Share")).toHaveLength(0);
  });

  it("F-319 F-450: sends the original bytes to both share actions, deletes the file after the sheet ends, and keeps the same chat mounted", async () => {
    const { drawn } = await setup();
    const transcript = one(drawn, "transcript");
    const remove = vi.fn<(name: string) => void>();
    const written: Array<{ name: string; bytes: Uint8Array }> = [];
    const saved = { end: "completed", activityType: SAVE_TO_FILES } as const;
    const activity = deferred<typeof saved>();
    const sheet = vi.fn(async () => saved).mockImplementationOnce(() => activity.promise);
    drawn.runtime.runtime.shareFile = createSharing({
      newName: () => "file",
      list: () => [],
      remove,
      sheet,
      cancel: () => {},
      later: () => {},
      write: async (_folder, name, bytes) => {
        written.push({ name, bytes });
        return "preview-file";
      },
    }).share;
    await open(drawn);
    await rendered(() => !!noteRow(drawn));
    await press(noteRow(drawn)!);
    await rendered(() => all(drawn, "task-file-text").length === 1);
    expect(textOf(one(drawn, "task-file-text"))).toBe(content.replace(SECRET, REDACTED));
    expect(textOf(one(drawn, "task-file-preview"))).not.toContain(SECRET);
    await press(buttons(drawn, "Share")[0]!);
    expect(sheet).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
    await act(async () => activity.resolve(saved));
    await press(buttons(drawn, "Save to Files")[0]!);
    expect(written).toEqual(
      Array(2).fill({
        name: `trail-${REDACTED}.txt`,
        bytes: utf8Bytes(content),
      }),
    );
    expect(sheet).toHaveBeenCalledTimes(2);
    expect(remove.mock.calls).toEqual([["file"], ["file"]]);
    scroll.scrollTo.mockClear();
    const chat = transcript.parent!.parent!;
    expect(chat.props.accessibilityElementsHidden).toBe(true);
    await back(drawn, "this task's files");
    await back(drawn, "chat");
    expect(one(drawn, "transcript")).toBe(transcript);
    expect(chat.props.accessibilityElementsHidden).toBe(false);
    await rendered(() => native.focused.at(-1) === "chat-more");
    expect(scroll.scrollTo).not.toHaveBeenCalled();
  });

  it("F-321 F-448: uses file-tool evidence to mark rows and refreshes both the list and the open file", async () => {
    const { drawn, gateway } = await setup();
    await open(drawn);
    await rendered(() => !!noteRow(drawn));
    await press(noteRow(drawn)!);
    await rendered(() => all(drawn, "task-file-text").length === 1);
    const calls = gateway.calls("sessions.files.list").length;
    let seq = 0;
    const event = (stream: string, data: Record<string, unknown>) =>
      gateway.emit("agent", agentEvent("run-files", ++seq, stream, data));
    await act(async () => {
      event("lifecycle", { phase: "start" });
      event("tool", {
        phase: "start",
        name: "write",
        toolCallId: "write-file",
        args: { path: note.path },
      });
    });
    gateway.handlers["sessions.files.get"] = () => answer("The file changed.");
    await act(async () =>
      event("tool", {
        phase: "result",
        name: "write",
        toolCallId: "write-file",
        isError: false,
        result: {
          content: [{ type: "text", text: "Wrote the file." }],
          details: { changed: true },
        },
      }),
    );
    await rendered(() => textOf(one(drawn, "task-file-text")) === "The file changed.");
    expect(gateway.calls("sessions.files.list").length).toBeGreaterThanOrEqual(calls + 2);
    await back(drawn, "this task's files");
    expect(noteRow(drawn)!.props.accessibilityLabel).toContain("Changed this run");
    await act(async () => event("lifecycle", { phase: "end" }));
    await rendered(() =>
      String(noteRow(drawn)?.props.accessibilityLabel).includes("Changed last run"),
    );
  });

  it("drops a result from a reader that left, and closes task info when the gateway changes", async () => {
    const { drawn, gateway, client } = await setup();
    await open(drawn);
    await rendered(() => !!noteRow(drawn));
    const reply = deferred<ReturnType<typeof answer>>();
    gateway.handlers["sessions.files.get"] = () => reply.promise;
    await press(noteRow(drawn)!);
    await rendered(() => gateway.calls("sessions.files.get").length === 1);
    await back(drawn, "this task's files");
    await act(async () => reply.resolve(answer("Old file read")));
    const second = deferred<ReturnType<typeof answer>>();
    gateway.handlers["sessions.files.get"] = () => second.promise;
    await press(noteRow(drawn)!);
    expect(all(drawn, "task-file-text")).toHaveLength(0);
    // Point the chat's host at a different target while an old preview is on its way.
    await act(async () => {
      client.store.update((state) => ({
        ...state,
        connection: { ...state.connection, target: state.connection.target + 1 },
      }));
    });
    await act(async () => second.resolve(answer("Old gateway read")));
    expect(all(drawn, "task-info")).toHaveLength(0);
    expect(one(drawn, "chat-more").props.menu.rows).toEqual([]);
  });

  it("holds Share and Save to Files after reconnect until the open file is read again", async () => {
    const { drawn, client, gateway } = await setup();
    const shareFile = vi.fn<Runtime["shareFile"]>(async () => "saved");
    drawn.runtime.runtime.shareFile = shareFile;
    await open(drawn);
    await rendered(() => !!noteRow(drawn));
    await press(noteRow(drawn)!);
    await rendered(() => all(drawn, "task-file-text").length === 1);
    const share = () => buttons(drawn, "Share")[0]!;
    const save = () => buttons(drawn, "Save to Files")[0]!;
    expect(share().props.disabled).toBe(false);
    expect(save().props.disabled).toBe(false);
    const before = client.state.connection.connectedAt;
    gateway.handlers["sessions.files.list"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "File listing refused." });
    };
    await act(async () => gateway.dropAll());
    await rendered(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.connectedAt !== before &&
        all(drawn, "task-files-error").length === 1,
    );
    expect(all(drawn, "task-file-text")).toHaveLength(1);
    expect(share().props.disabled).toBe(true);
    expect(save().props.disabled).toBe(true);
    await press(share());
    await press(save());
    expect(shareFile).not.toHaveBeenCalled();

    gateway.handlers["sessions.files.list"] = () => listed;
    gateway.handlers["sessions.files.get"] = () => answer("From the new socket.");
    await press(buttons(drawn, "Try again")[0]!);
    await rendered(() => share().props.disabled === false);
    await press(save());
    expect(shareFile).toHaveBeenCalledWith(
      `trail-${REDACTED}.txt`,
      utf8Bytes("From the new socket."),
      expect.any(Object),
    );
  });
});

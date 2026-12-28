// Coming back to a chat from the message a Sent line led to opens that line's card, which can add
// several screens (#6626). The line stays where it was, also when it was followed from the very end
// of the chat, which the chat otherwise follows as it grows. The real chat over a stand-in scroller,
// laid out by the heights given here. visual/bot-message-sent-engine.visual.spec.ts has the browser's.
import {
  emptyActivity,
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type Task,
  type TranscriptItem,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { rememberReturn } from "../src/cards/MessagedCard.tsx";
import { Conversation } from "../src/Conversation.tsx";
import { act, create, setUpRailWorld, type Renderer } from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();

const VIEW = 400;
/** What was said before the line, the line, all its card opens to, and what was said after it. */
const [BEFORE, LINE, CARD, AFTER] = [1000, 30, 2400, 80];
/** The end of the chat with the line folded. */
const END = BEFORE + LINE + AFTER - VIEW;
const CHAT = "chat";

class Part extends EventTarget {
  parentElement: Part | null = null;
  readonly firstElementChild = null;
  readonly lastElementChild = null;
  readonly isConnected = true;
  closest(_: string): unknown {
    return null;
  }
  querySelector(_: string): unknown {
    return null;
  }
  querySelectorAll(_: string): unknown[] {
    return [];
  }
}
class Card extends Part {
  open = false;
  focused = false;
  readonly marks = new Set<string>();
  readonly way = { textContent: "Open in Moss", focus: () => (this.focused = true) };
  override closest(selector: string): unknown {
    if (selector === "details") return this;
    return /transcript/.test(selector) ? this.parentElement : null;
  }
  override querySelectorAll() {
    return [this.way];
  }
  setAttribute(name: string) {
    this.marks.add(name);
  }
  removeAttribute(name: string) {
    this.marks.delete(name);
  }
}
class Chat extends Part {
  readonly card = Object.assign(new Card(), { parentElement: this });
  readonly clientHeight = VIEW;
  #top = 0;
  get scrollHeight() {
    return BEFORE + LINE + (this.card.open ? CARD : 0) + AFTER;
  }
  get scrollTop() {
    return this.#top;
  }
  set scrollTop(top: number) {
    this.#top = Math.min(Math.max(top, 0), this.scrollHeight - VIEW);
  }
  /** Where the line is in the view. */
  get line() {
    return BEFORE - this.scrollTop;
  }
  override querySelector(selector: string) {
    return [...this.card.marks].some((mark) => selector === `[${mark}]`) ? this.card : null;
  }
  getBoundingClientRect() {
    return { top: 0, bottom: VIEW, height: VIEW };
  }
}

let frames: (() => void)[] = [];
const watching = new Set<() => void>();
beforeAll(() => {
  const element = () => ({ style: {}, dataset: {}, append: () => {}, remove: () => {} });
  const head = { append: () => {} };
  Object.assign(globalThis.document, { createElement: element, head, querySelectorAll: () => [] });
  Object.assign(globalThis, { innerHeight: 900 });
  vi.stubGlobal("Element", Part);
  vi.stubGlobal("HTMLDetailsElement", Card);
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal(
    "ResizeObserver",
    class {
      readonly hear: () => void;
      constructor(hear: () => void) {
        this.hear = hear;
      }
      observe() {
        watching.add(this.hear);
      }
      disconnect() {
        watching.delete(this.hear);
      }
    },
  );
});

let shown: Renderer | null = null;
afterEach(async () => {
  await act(() => shown?.unmount());
  shown = null;
  frames = [];
});

/** Lark's chat opened again, with `chat` as its scroller. */
async function open(chat: Chat) {
  const bot = { id: "lark", name: "Lark", role: "", status: "idle" } as unknown as Bot;
  const task = {
    ...{ key: CHAT, botId: "lark", title: "Labels", status: "done", updatedAt: 1 },
  } as unknown as Task;
  const item: TranscriptItem = {
    ...{ id: "said", messageId: "said", role: "assistant", timestamp: 1, model: null },
    blocks: [{ kind: "text", text: "I asked Moss.", messageId: "said" }],
  };
  const transcript = {
    ...emptyActivity,
    ...{ linkedRuns: {}, interSession: [], mcpTools: {}, sessionKey: CHAT, status: "ready" },
    ...{ items: [item], error: null, hasMore: false, live: null, loadedAt: 1 },
  } as unknown as ClawtrateState["transcripts"][string];
  const state = {
    ...initialState,
    connection: { ...initialState.connection, status: "connected", engine: true, connectedAt: 1 },
    bots: [bot],
    tasksByBot: { lark: [task] },
    transcripts: { [CHAT]: transcript },
  } as ClawtrateState;
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" },
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  const props = {
    ...{ task, bot, taskCount: 1, discovery: state.discovery, transcript },
    ...{ openError: null, panelOpen: false, strip: null, refreshNote: false },
    ...{ interactive: true, connection: state.connection, online: true, current: true },
    ...{ onTogglePanel() {}, onOpenPanel() {}, onBack() {}, onReload() {} },
  };
  await act(async () => {
    shown = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(Conversation, props as never),
      }),
      {
        createNodeMock: ({ type, props }: { type: unknown; props: Record<string, unknown> }) =>
          type === "span" && props.hidden === true ? { closest: () => chat } : null,
      },
    );
  });
}

for (const [from, top] of [
  ["the end of the chat", END],
  ["further up", END - 60],
] as const)
  it(`#6626: back at a Sent line followed from ${from}, its long card opens below it and the line stays where it was`, async () => {
    const chat = new Chat();
    chat.scrollTop = top;
    const { line } = chat;
    rememberReturn(CHAT, "lark", "card", { closest: () => chat } as unknown as Element);
    vi.spyOn(document, "getElementById").mockImplementation((id) =>
      id === "card" ? (chat.card as unknown as HTMLElement) : null,
    );
    await open(chat);
    // Opened again, the chat is at its end until the way back has the card.
    expect(chat.scrollTop).toBe(END);
    await act(() => {
      for (let n = 0; n < 20 && frames.length > 0; n += 1)
        for (const run of frames.splice(0)) run();
    });
    expect(chat.card).toMatchObject({ open: true, focused: true });
    expect(chat.line).toBe(line);
    // The browser says the card grew, then that the chat scrolled: it still isn't at its end.
    await act(() => {
      for (const hear of watching) hear();
      chat.dispatchEvent(new Event("scroll"));
      for (const hear of watching) hear();
    });
    expect(chat.line).toBe(line);
  });

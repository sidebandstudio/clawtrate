// A chat of another computer shown from the view kept of it, which the host then refuses to open:
// the reason is said over the kept words, with Try again, and never only "Syncing…".
import {
  emptyActivity,
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ConnectionState,
  type HostInfo,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { Conversation } from "../src/Conversation.tsx";

// The server renderer can't draw Conversation's composer portal (#2011): draw it in place.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
vi.mock("../src/preferences.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useShowCommands: () => [false, () => {}],
  useShowThinking: () => [false, () => {}],
}));
vi.mock("../src/task-model.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useModelChanges: () => [],
  useRunEffortsVersion: () => 0,
}));
vi.mock("../src/actions/view-state.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useView: (_task: string, _key: string, fallback: unknown) => [fallback, () => {}],
}));

const KEY = "t-otto";
const WORDS = "The plums are on row 3.";
const REASON = "A view can hold 8 tasks open at once.";
/** The reason as the desktop app's window gets it. */
const REFUSED = `Error invoking remote method 'clawtrate:command': Error: ${REASON}`;
const info: HostInfo = { kind: "desktop", version: "0.1.0" };
const bot = { id: "otto", name: "Otto", role: "", status: "idle" } as unknown as Bot;
const task = { key: KEY, botId: "otto", title: "Notes", status: "idle" } as unknown as Task;
const words = {
  ...{ ...emptyActivity, linkedRuns: {}, interSession: [], mcpTools: {}, sessionKey: KEY },
  ...{ status: "ready", runs: [], error: null, hasMore: false, live: null, loadedAt: 1 },
  items: [
    {
      ...{ id: "a", role: "assistant", timestamp: 1, model: null },
      blocks: [{ kind: "text", text: WORDS }],
    },
  ],
} as unknown as Transcript;

/** The chat as drawn: `kept` while the view kept holds it, with the words kept of it, if any. */
function drawn(transcript: Transcript | undefined, openError: string | null, kept = true): string {
  const connection: ConnectionState = {
    ...initialState.connection,
    status: "connected",
    engine: true,
    canOperate: true,
    ...(kept && { saved: { at: 1, tasks: [KEY], url: null } }),
  };
  const state = { ...initialState, connection, bots: [bot], tasksByBot: { otto: [task] } };
  const bridge = {
    info,
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: () => Promise.reject(new Error("not in this test")),
  } as unknown as ClawtrateBridge;
  vi.stubGlobal("document", { documentElement: { dataset: {} }, createElement: () => ({}) });
  try {
    return renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(Conversation, {
          ...{ task, bot, taskCount: 1, discovery: state.discovery, transcript, openError },
          ...{ panelOpen: false, strip: null, refreshNote: false, interactive: false },
          ...{ connection, online: true, current: true },
          onTogglePanel: () => {},
          onOpenPanel: () => {},
          onBack: () => {},
          onReload: () => {},
        }),
      }),
    );
  } finally {
    vi.unstubAllGlobals();
  }
}

describe("a chat of a kept view the host refuses to open", () => {
  it("#ISSUE: says why over the kept words, with Try again", () => {
    const html = drawn(words, REFUSED);
    for (const said of [WORDS, `>${REASON}<`, "Try again"]) expect(html).toContain(said);
  });

  it("#ISSUE: says why where no words were kept", () => {
    const html = drawn(undefined, REFUSED);
    for (const said of [`>${REASON}<`, "Try again"]) expect(html).toContain(said);
  });

  it("#ISSUE: says nothing while nothing was refused, nor once the chat is its own", () => {
    expect(drawn(words, null)).not.toContain("Try again");
    expect(drawn(words, REFUSED, false)).not.toContain(REASON);
  });
});

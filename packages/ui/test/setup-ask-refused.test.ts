// A bot's ask to set up that was refused: on the engine, the line under its button says why in the
// engine's words; on a gateway, nothing changes.
import {
  emptyActivity,
  initialState,
  setupMessage,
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
import { setupAskFor } from "../src/bots/setup-ask.ts";
import { sendSetup } from "../src/bots/send-setup.ts";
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
// The main task's job line reads its own store; it isn't what this draws.
vi.mock("../src/bots/JobLine.tsx", () => ({ JobLine: () => null }));
vi.mock("../src/actions/view-state.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useView: (_task: string, _key: string, fallback: unknown) => [fallback, () => {}],
}));

const KEY = "agent:pip:main";
const REFUSAL = "That task does not exist.";
const STAMP = { gatewayId: "engine-a", target: 2 };
const bot = { id: "pip", name: "Pip", role: "", status: "idle" } as unknown as Bot;
const task = { key: KEY, botId: "pip", title: "", isMain: true, updatedAt: 1 } as unknown as Task;
const info: HostInfo = { kind: "desktop", version: "0.1.0" };
const transcript = {
  ...emptyActivity,
  linkedRuns: {},
  interSession: [],
  mcpTools: {},
  sessionKey: KEY,
  status: "ready",
  items: [],
  runs: [],
  error: null,
  hasMore: false,
  live: null,
  loadedAt: 1,
} as unknown as Transcript;

const refuse = async () => {
  throw new Error(REFUSAL);
};

function render(engine: boolean, refused: string | undefined): string {
  const connection: ConnectionState = {
    ...initialState.connection,
    status: "connected",
    canOperate: true,
    ...(engine ? { engine: true } : {}),
  };
  const state = { ...initialState, connection, bots: [bot], tasksByBot: { pip: [task] } };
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
          task,
          bot,
          taskCount: 1,
          discovery: {
            status: "ready",
            error: null,
            detail: null,
            partial: false,
            tasksRead: null,
          },
          transcript,
          openError: null,
          panelOpen: false,
          onTogglePanel: () => {},
          onOpenPanel: () => {},
          onBack: () => {},
          onReload: () => {},
          strip: null,
          refreshNote: false,
          interactive: true,
          connection,
          online: true,
          current: true,
          setupAsk: { state: "unasked", ask: () => {}, drop: () => {}, refused },
        }),
      }),
    );
  } finally {
    vi.unstubAllGlobals();
  }
}

describe("a refused ask to set up", () => {
  it("keeps the engine's words on the engine, and nothing more on a gateway", async () => {
    const ask = setupAskFor("pip", "Waters the plants.", STAMP)!;
    expect(await sendSetup(ask, KEY, STAMP, refuse, true)).toEqual({
      ...ask,
      state: "unasked",
      refused: REFUSAL,
    });
    expect(await sendSetup(ask, KEY, STAMP, refuse)).toEqual({ ...ask, state: "unasked" });
    expect(ask.text).toBe(setupMessage("Waters the plants."));
  });

  it("#4659: refused at the bot's weekly limit, keeps whose limit, and goes once anyway when told to", async () => {
    const ask = setupAskFor("pip", "Waters the plants.", STAMP)!;
    const week = { botId: "pip", botName: "Pip", tokens: 1000, resetsAt: 9000, mayChange: true };
    const atLimit = async () => {
      throw Object.assign(new Error("Pip has used its 1,000 tokens."), { weekLimit: week });
    };
    const held = await sendSetup(ask, KEY, STAMP, atLimit, true);
    expect(held).toMatchObject({
      state: "unasked",
      refused: "Pip has used its 1,000 tokens.",
      week,
    });
    // Refused for another reason since, nothing of the limit is left.
    expect(await sendSetup(held!, KEY, STAMP, refuse, true)).not.toHaveProperty("week");
    const sent: unknown[] = [];
    await sendSetup(held!, KEY, STAMP, async (command) => void sent.push(command), true, true);
    expect(sent).toMatchObject([{ type: "sendSetupMessage", key: KEY, pastWeekLimit: true }]);
  });

  it("asks the engine even with no engine id, so a press is never silent", async () => {
    const ask = { ...setupAskFor("pip", "Waters the plants.", null)! };
    const none = { gatewayId: null, target: 3 };
    expect(await sendSetup(ask, KEY, none, refuse, true)).toMatchObject({ refused: REFUSAL });
    const sent: unknown[] = [];
    await sendSetup(ask, KEY, none, async (command) => void sent.push(command));
    expect(sent).toEqual([]);
  });

  it("shows the refusal under the button on the engine, never on a gateway", () => {
    const shown = render(true, REFUSAL);
    expect(shown).toContain("Ask Pip to set up");
    expect(shown).toMatch(new RegExp(`Ask Pip to set up</button></div><p role="alert">${REFUSAL}`));
    expect(render(false, REFUSAL)).not.toContain(REFUSAL);
    expect(render(true, undefined)).not.toContain('role="alert"');
  });
});

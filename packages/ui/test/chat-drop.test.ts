// Another chat held over a conversation: all of it takes the chat and says what a drop does, and a
// dropped file keeps its own meaning. The real conversation and composer on a stand-in for the host.
import {
  initialState,
  THREAD_DRAG_TYPE,
  threadLinkMarkdown,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type Task,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { Conversation } from "../src/Conversation.tsx";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import { dragThread, linksHere } from "../src/thread-links.ts";
import { act, create, drawnText, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();
// The composer is drawn into an element of its own.
beforeAll(() => {
  const element = () => ({ style: {}, dataset: {}, append: () => {}, remove: () => {} });
  Object.assign(globalThis.document, { createElement: element });
});

const HERE = "11111111-1111-4111-8111-111111111111";
const OTTO = { id: "otto", name: "Otto", role: "", status: "ready" } as unknown as Bot;
const POND = { key: "pond", botId: "wren", title: "Pond notes", status: "idle" } as unknown as Task;
const LINK = threadLinkMarkdown({ gateway: HERE, key: "pond" }, "")!;

let tree: Renderer | null = null;
afterEach(async () => {
  dragThread(null);
  if (tree) await act(() => tree!.unmount());
  tree = null;
});

let chats = 0;
/** Each time another chat, `open`, with a draft of its own. */
async function conversation() {
  const open = `t${++chats}`;
  const OPEN = { key: open, botId: "otto", title: "This chat", status: "idle" } as unknown as Task;
  const connection = {
    ...initialState.connection,
    ...{ status: "connected", engine: true, gatewayId: HERE, target: 0, connectedAt: 1 },
    ...{ canOperate: true, canApprove: true, canAnswer: true },
  } as ClawtrateState["connection"];
  const transcript = transcriptOf(
    open,
    fromSnapshot({
      ...{ t: "task.snapshot", taskId: open, sequence: 0, earlier: false },
      task: { id: open, botId: "otto", title: "This chat", status: "idle", waitingFor: null },
      ...{ messages: [], turns: [], items: [], requests: [] },
    } as never),
    50,
  );
  const state = {
    ...initialState,
    connection,
    bots: [OTTO],
    tasksByBot: { otto: [OPEN], wren: [POND] },
    transcripts: { [open]: transcript },
  } as unknown as ClawtrateState;
  const invoke = async (command: BridgeCommand): Promise<unknown> => {
    if (command.type === "linkTasks")
      return command.keys.map((key) => ({ link: { gateway: HERE, key }, title: "Pond notes" }));
    if (command.type === "listArchived") return { tasks: [], more: false };
    return command.type === "readComposerMenu" ? [] : {};
  };
  const none = () => {};
  const attached: string[] = [];
  const attach = async ({
    name,
    type,
    data,
  }: {
    name: string;
    type: string;
    data: ArrayBuffer;
  }) => {
    attached.push(name);
    return { id: `file-${name}`, fileName: name, mimeType: type, sizeBytes: data.byteLength };
  };
  const bridge = {
    ...{ info: { kind: "desktop", version: "0.1.0" }, getState: () => state },
    ...{ subscribe: () => none, send: invoke, invoke, attach },
  } as unknown as ClawtrateBridge;
  const page = createElement(BridgeProvider, {
    bridge,
    children: createElement(ThreadLinksContext, {
      value: { engine: true, gatewayId: HERE, tasks: [OPEN, POND], bot: () => null } as never,
      children: createElement(Conversation, {
        ...{ task: OPEN, bot: OTTO, taskCount: 1, discovery: state.discovery, transcript },
        ...{ openError: null, panelOpen: false, onTogglePanel: none, onOpenPanel: none },
        ...{ onBack: none, onReload: none, strip: null, refreshNote: false, interactive: true },
        ...{ connection, online: true, current: true, machine: HERE },
      }),
    }),
  });
  // The message field as the page has it: `hidden` in its place, `inert` behind a drawer.
  const seen = { hidden: false, inert: false };
  const field = {
    ...{ isConnected: true, focus: none, style: {}, value: "", selectionStart: 0, selectionEnd: 0 },
    ...{ addEventListener: none, removeEventListener: none, setSelectionRange: none },
    getClientRects: () => ({ length: 1 }),
    checkVisibility: (how?: { visibilityProperty?: boolean }) =>
      !(seen.hidden && how?.visibilityProperty),
    closest: () => (seen.inert ? {} : null),
  };
  const createNodeMock = ({ type }: { type: string }) => (type === "textarea" ? field : null);
  await act(() => void (tree = create(page, { createNodeMock })));
  const found = (id: string) =>
    tree!.root.findAll(
      ({ type, props }) => typeof type === "string" && props["data-testid"] === id,
    );
  /** `name` on the conversation itself, away from the message box, or on `target`; whether it was taken. */
  const fire = async (
    name: "onDragOver" | "onDrop",
    types: string[],
    files: unknown[] = [],
    target: object | null = null,
  ) => {
    const [section] = tree!.root.findAll(({ type }) => type === "section");
    let taken = false;
    const dataTransfer = { types, files, dropEffect: "none", getData: () => LINK };
    await act(async () => {
      (section!.props[name] as (event: unknown) => void)({
        ...{ target: target ?? section, dataTransfer, preventDefault: () => (taken = true) },
      });
      await new Promise<void>((done) => setTimeout(done, 5));
    });
    return taken && dataTransfer.dropEffect;
  };
  const said = (id: string) =>
    found(id).map((each) => (id === "thread-chip" ? drawnText(each) : textOf(each)).trim());
  const files = () =>
    tree!.root
      .findAll(({ type, props }) => type === "button" && props.className === "chip-remove")
      .map(({ props }) => props["aria-label"]);
  return { fire, said, seen, open, attached, files };
}

describe("another chat held over the conversation", () => {
  it("#7263: is taken anywhere over it, says which bot reads it, and let go is the chat's chip", async () => {
    const at = await conversation();
    dragThread("pond");
    expect(await at.fire("onDragOver", [THREAD_DRAG_TYPE])).toBe("link");
    expect([at.said("chat-drop"), at.said("file-drop")]).toEqual([["Let Otto read this chat"], []]);
    await at.fire("onDrop", [THREAD_DRAG_TYPE]);
    expect([at.said("chat-drop"), at.said("thread-chip")]).toEqual([[], ["Pond notes"]]);
    // Linked already: nothing more to take.
    expect(await at.fire("onDragOver", [THREAD_DRAG_TYPE])).toBe(false);
    expect(at.said("chat-drop")).toEqual([]);
  });

  it("#7263: is not taken when it is this chat, and its link never lands as text", async () => {
    const at = await conversation();
    dragThread(at.open);
    expect(await at.fire("onDragOver", [THREAD_DRAG_TYPE])).toBe(false);
    expect(at.said("chat-drop")).toEqual([]);
    expect(await at.fire("onDrop", [THREAD_DRAG_TYPE])).not.toBe(false);
    expect(at.said("thread-chip")).toEqual([]);
  });

  it("#7263: is offered from the menu and Search only while the box is on screen and takes it", async () => {
    const at = await conversation();
    expect(linksHere("pond")?.bot).toBe("Otto");
    // This chat itself, and one the list doesn't hold.
    expect([linksHere(at.open), linksHere("gone")]).toEqual([null, null]);
    // Settings in the chat's place, then a drawer over it.
    at.seen.hidden = true;
    expect(linksHere("pond")).toBeNull();
    Object.assign(at.seen, { hidden: false, inert: true });
    expect(linksHere("pond")).toBeNull();
    at.seen.inert = false;
    await act(async () => {
      linksHere("pond")!.link(LINK);
      await new Promise<void>((done) => setTimeout(done, 5));
    });
    expect([at.said("thread-chip"), linksHere("pond")]).toEqual([["Pond notes"], null]);
    // No chat open: no box.
    await act(() => tree!.unmount());
    tree = null;
    expect(linksHere("pond")).toBeNull();
  });

  it("#7263: is told apart from a file, which is attached as before", async () => {
    const at = await conversation();
    expect(await at.fire("onDragOver", ["Files"])).toBe("copy");
    expect([at.said("file-drop"), at.said("chat-drop")]).toEqual([
      ["Drop to attach to your message to Otto"],
      [],
    ]);
    const file = new File(["Reeds"], "reeds.txt", { type: "text/plain" });
    await at.fire("onDrop", ["Files"], [file]);
    expect([at.attached, at.files()]).toEqual([["reeds.txt"], ["Remove reeds.txt"]]);
    expect([at.said("file-drop"), at.said("thread-chip")]).toEqual([[], []]);
  });

  it("#6499: neither a chat nor a file is taken while a form over the conversation is under the pointer", async () => {
    const at = await conversation();
    dragThread("pond");
    const form = { closest: (what: string) => (what === "dialog" ? {} : null) };
    for (const type of [THREAD_DRAG_TYPE, "Files"]) {
      expect(await at.fire("onDragOver", [type], [], form)).toBe("none");
      expect([at.said("chat-drop"), at.said("file-drop")]).toEqual([[], []]);
    }
  });
});

// A message the person sent, found by search (#2906): its row says "You to" the bot it went to, in
// the line it draws and in its accessible name, so two bots' tasks of one title and one message
// give two results that say which bot each opens. A bot's message names the bot.
import {
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type MessageHit,
  type Task,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";

type Instance = {
  props: Record<string, unknown> & { children?: unknown };
  findAllByProps(props: Record<string, unknown>): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// No page here: the palette finds no row to scroll to, and the avatars' keyframes are in already.
(globalThis as { document?: unknown }).document ??= {
  getElementById: (id: string) => (id === "avatar-keyframes" ? {} : null),
};

const TITLE = "Garden notes";
const SENT = "Water the tomatoes";
const bot = (id: string, name: string): Bot => ({
  id,
  name,
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
});
const task = (botId: string): Task => ({
  key: `agent:${botId}:garden`,
  botId,
  sessionId: `s-${botId}`,
  title: TITLE,
  preview: null,
  updatedAt: 1,
  status: "idle",
  unread: false,
});
const hit = (botId: string, role: MessageHit["role"], n: number): MessageHit => ({
  sessionKey: `agent:${botId}:garden`,
  sessionId: `s-${botId}`,
  messageId: `m-${botId}-${role}`,
  botId,
  role,
  timestamp: null,
  snippet: role === "user" ? SENT : `Watered, ${n}`,
});

const state: ClawtrateState = {
  ...initialState,
  connection: { ...initialState.connection, status: "connected", gatewayUrl: "ws://test/ws" },
  bots: [bot("ada", "Ada"), bot("otto", "Otto")],
  tasksByBot: { ada: [task("ada")], otto: [task("otto")] },
};

let bridge: ClawtrateBridge;
vi.mock("../src/bridge.tsx", () => ({ useBridge: () => bridge }));
const { SearchPalette } = await import("../src/search/SearchPalette.tsx");

let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
});

/** The text an element draws, its pieces joined. */
function text(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  if (typeof node !== "object" || node === null || !("props" in node)) return "";
  return text((node as Instance).props.children);
}

it("F-033: two bots' tasks of one title and one sent message give two results, each naming its bot", async () => {
  const hits = [hit("ada", "user", 1), hit("otto", "user", 2), hit("ada", "assistant", 3)];
  bridge = {
    invoke: (command: { type: string }) =>
      command.type === "searchMessages"
        ? Promise.resolve({
            hits,
            titles: {},
            truncated: false,
            indexing: false,
            archivedExcluded: 0,
          })
        : new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  await act(async () => {
    tree = create(
      createElement(SearchPalette, { state, mac: true, onOpen: () => {}, onClose: () => {} }),
    );
  });
  const field = tree!.root.findAllByProps({ role: "combobox" })[0]!;
  await act(async () => {
    (field.props.onChange as (event: unknown) => void)({ target: { value: "water" } });
  });
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 400)));
  const [group] = tree!.root.findAllByProps({ "data-testid": "search-group-messages" });
  const rows = group!.findAllByProps({ role: "option" }).filter((row) => row.props["aria-label"]);
  expect(rows.map((row) => [text(row.props.children), row.props["aria-label"]])).toEqual([
    [`${TITLE} · You to Ada${SENT}Go to message`, `Message in ${TITLE}, from you to Ada: ${SENT}`],
    [
      `${TITLE} · You to Otto${SENT}Go to message`,
      `Message in ${TITLE}, from you to Otto: ${SENT}`,
    ],
    [`${TITLE} · AdaWatered, 3Go to message`, `Message in ${TITLE}, from Ada: Watered, 3`],
  ]);
});

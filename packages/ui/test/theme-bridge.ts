// Both entry points ask the host after mounting. Exercise that read with the same bridge replies.
import { createRequire } from "node:module";
import {
  initialState,
  type AccountsState,
  type AgentAskEnd,
  type BridgeCommand,
  type ClawtrateBridge,
} from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import { vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";

const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: ReactElement): {
    root: {
      findByProps(props: object): { props: Record<string, unknown> };
      findAll(match: (node: TestNode) => boolean): TestNode[];
    };
    toJSON(): unknown;
    unmount(): void;
  };
  act(work: () => void | Promise<void>): Promise<void>;
};
type TestNode = { type: unknown; props: Record<string, unknown>; children: (TestNode | string)[] };

export { act };

const subscriptions = ["claude"];
const model = {
  provider: "claude",
  id: "sonnet",
  name: "Sonnet",
  levels: [],
  defaultLevel: null,
  available: true,
};
export const subscriptionReplies = [
  { name: "no answer", reply: undefined, enabled: false },
  { name: "null", reply: null, enabled: false },
  { name: "missing subscriptions", reply: {}, enabled: false },
  { name: "a string", reply: { subscriptions: "x" }, enabled: false },
  { name: "a non-string id", reply: { subscriptions: [1] }, enabled: false },
  { name: "null models", reply: { subscriptions, ownModels: null }, enabled: false },
  { name: "an array instead of a map", reply: { subscriptions, ownModels: [] }, enabled: false },
  { name: "a non-plain object", reply: { subscriptions, ownModels: new Map() }, enabled: false },
  { name: "a non-array list", reply: { subscriptions, ownModels: { claude: 1 } }, enabled: false },
  { name: "a null model", reply: { subscriptions, ownModels: { claude: [null] } }, enabled: false },
  {
    name: "an invalid model name",
    reply: { subscriptions, ownModels: { claude: [{ ...model, name: {} }] } },
    enabled: false,
  },
  { name: "the original reply without ownModels", reply: { subscriptions }, enabled: true },
  { name: "an empty list", reply: { subscriptions, ownModels: { claude: [] } }, enabled: true },
  {
    name: "a subscription's own model",
    reply: { subscriptions, ownModels: { claude: [model] } },
    enabled: true,
  },
];

export async function shownFor(
  children: ReactElement,
  reply: unknown,
  accounts = initialState.accounts,
) {
  const view = await mountTheme(children, accounts, [], { reply });
  const shown = view.tree.toJSON() !== null;
  await view.close();
  return shown;
}

/** An open designer or composer, with one default and one changing named subscription. */
export async function mountTheme(
  children: ReactElement,
  accounts: AccountsState,
  models: string[],
  fixed?: { reply: unknown; engine?: true; owner?: boolean },
) {
  const listeners = new Set<() => void>();
  const asked: BridgeCommand[] = [];
  /** `levels`: what each model lists, by its id, where it lists any. */
  const question: {
    asks?: unknown;
    end?: AgentAskEnd;
    levels?: Record<string, { levels: string[]; defaultLevel?: string }>;
  } = {};
  const listing = (id: string, name: string) => ({
    ...model,
    id,
    name,
    ...question.levels?.[id],
  });
  const remember = (id: string, name?: string) =>
    vi.stubGlobal("localStorage", {
      getItem: (key: string) =>
        key === "clawtrate.themeDesigner"
          ? JSON.stringify({ subscription: "work", model: id, name })
          : null,
    });
  if (!fixed) remember("old");
  let state = {
    ...initialState,
    accounts: { ...accounts, readAt: 1 },
    connection: {
      ...initialState.connection,
      status: "connected",
      engine: fixed?.engine,
      gatewayId: fixed?.engine ? "garden" : null,
      canManage: fixed?.owner ?? initialState.connection.canManage,
      canOperate: fixed?.owner !== undefined || initialState.connection.canOperate,
    },
    ...(fixed?.owner !== undefined && {
      engineAgents: [{ agent: "codex", state: "not-signed-in" }],
    }),
  };
  const bridge = {
    info: { engine: true },
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async invoke(command: BridgeCommand) {
      if (fixed) return fixed.reply;
      if (command.type === "listAskableSubscriptions")
        return {
          subscriptions: ["claude", "work"],
          asks: question.asks,
          ownModels: {
            claude: [listing(model.id, model.name)],
            work: models.map((id) => listing(id, id)),
          },
        };
      asked.push(command);
      return question.end ?? { refused: "Stopped.", kind: "stopped" };
    },
  } as unknown as ClawtrateBridge;
  let tree!: ReturnType<typeof create>;
  await act(() => {
    tree = create(createElement(BridgeProvider, { bridge, children }));
  });
  return {
    tree,
    bridge,
    asked,
    question,
    remember,
    rememberNamed: (name: string) => remember("old", name),
    picker: () => tree.root.findByProps({ className: "td-model" }).props["aria-label"],
    refresh: (next: string[]) =>
      act(() => {
        models = next;
        state = { ...state, accounts: { ...state.accounts, readAt: state.accounts.readAt + 1 } };
        for (const listener of listeners) listener();
      }),
    async close() {
      await act(() => tree.unmount());
      if (!fixed) vi.unstubAllGlobals();
    },
  };
}

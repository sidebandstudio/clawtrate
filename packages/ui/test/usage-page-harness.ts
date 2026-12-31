// Settings › Usage drawn whole with react-test-renderer, over a stand-in for the engine's answers.
// Every bot, subscription and number is made up. The test file mocks Dialog.tsx, whose own needs a
// real document.
import {
  initialAccountsState,
  initialState,
  type Bot,
  type BotHome,
  type BotWeek,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type GatewayAccount,
  type Task,
  type UsageHistory,
  type UsageHistoryRow,
  type UsageRange,
  type WeekLimit,
  type WorkCounts,
} from "@clawtrate/core";
import { createElement, type ReactNode } from "react";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { useUsagePage } from "../src/settings/UsagePage.tsx";
import { act, create, type Instance } from "./rail-harness.ts";

const HOUR = 3_600_000;
const NOW = Date.now();

/** A subscription of Codex by the name a person gave it; none for Codex's own. */
export const subscription = (id: string, label = "Default") =>
  ({
    ...{ id: `codex:${id}`, provider: "codex", subscription: id, label, status: "ok" },
  }) as unknown as GatewayAccount;

/** One run of `botId` in the last hour, of 1,250 tokens. */
export const used = (
  botId: string,
  account: string,
  more: Partial<UsageHistoryRow> = {},
): UsageHistoryRow => ({
  ...{ bucket: 0, botId, agent: "codex", account, model: null },
  ...{ runs: 1, counted: 1, partly: 0, unreported: 0 },
  tokens: { read: 1_250, reread: 0, written: 0 },
  ...more,
});

type Drawn = Instance & { children: (Drawn | string)[] };
export const textOf = (node: Drawn | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

/** The page, with `rows` in every range but those `rowsIn` has, `week` as each bot's week and 60% left of every plan. */
export async function openUsage({
  accounts,
  bots,
  rows,
  rowsIn = {},
  asks = null,
  week,
  weekLimit = null,
  saveLimit,
  work = [],
  tasks = [],
  botHomes,
}: {
  accounts: GatewayAccount[];
  /** Each bot's id, which is its name too, and the subscription it is on. */
  bots: Record<string, string>;
  rows: UsageHistoryRow[];
  rowsIn?: Partial<Record<UsageRange, UsageHistoryRow[]>>;
  /** The subscription Providers opened it for. */
  asks?: string | null;
  week?: Partial<BotWeek>;
  /** Every bot's weekly limit; none unless given. */
  weekLimit?: WeekLimit | null;
  saveLimit?: Promise<void>;
  /** What each finished run went to; no work unless given. */
  work?: WorkCounts["rows"];
  /** The first bot's tasks in the sidebar; none unless given. */
  tasks?: Task[];
  /** The computers the sidebar lists; none unless given. */
  botHomes?: BotHome[] | undefined;
}) {
  let state = {
    ...initialState,
    connection: {
      ...initialState.connection,
      ...{ status: "connected", engine: true, gatewayId: "gw", target: 1, connectedAt: 1 },
      ...{ canOperate: true, canManage: true, scopes: ["read", "operate", "manage", "owner"] },
    },
    bots: Object.keys(bots).map((id) => ({ id, name: id, weekLimit }) as unknown as Bot),
    botHomes,
    tasksByBot: { [Object.keys(bots)[0]!]: tasks },
    accounts: {
      ...initialAccountsState,
      status: "ready",
      accounts,
      bindings: Object.entries(bots).map(([botId, account]) => ({
        ...{ botId, account, provider: "codex" },
      })),
    },
    usage: {
      ...initialState.usage,
      limits: {
        ...{ status: "ok", updatedAt: NOW, refreshing: false },
        providers: accounts.map(({ id }) => ({
          ...{ provider: "codex", displayName: "Codex", error: null, account: id },
          windows: [{ label: "Week", usedPercent: 40, resetAt: NOW + 24 * HOUR, readAt: NOW }],
        })),
      },
    },
  } as unknown as ClawtrateState;
  const historyOf = (range: UsageRange): UsageHistory => ({
    range,
    starts: [NOW - HOUR, NOW + HOUR],
    countedFrom: null,
    ran: true,
    rows: rowsIn[range] ?? rows,
  });
  const ask = asks === null ? null : { account: asks };
  const asked: BridgeCommand[] = [];
  const answers: Record<string, unknown> = {
    setBotWeekLimit: saveLimit,
    readWorkCounts: { since: 0, rows: work },
    readBotWeek: {
      ...{ limit: null, used: 0, reached: false, counted: 0, unreported: 0, partly: 0, going: 0 },
      ...{ from: NOW - 24 * HOUR, resetsAt: NOW + 24 * HOUR, countedFrom: null, reports: true },
      ...week,
    },
  };
  const listeners = new Set<() => void>();
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" },
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    invoke: async (command: BridgeCommand) => {
      asked.push(command);
      if (command.type === "readUsageHistory") return historyOf(command.range);
      return answers[command.type];
    },
  } as unknown as ClawtrateBridge;
  function Page(): ReactNode {
    const view = useUsagePage({
      ...{ title: "Usage", bots: useClawtrateState().bots, active: true, shown: true, away: false },
      ...{ asked: ask, toNav: null, announce: () => {}, onOpenAccount: () => {} },
    });
    return createElement("main", null, view.title, view.back, view.body);
  }
  const settle = (work: () => void) =>
    act(async () => {
      work();
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    });
  let page!: ReturnType<typeof create>;
  await settle(() => {
    page = create(createElement(BridgeProvider, { bridge, children: createElement(Page) }));
  });
  const all = (is: (node: Drawn) => boolean) =>
    page.root.findAll((node) => typeof node.type === "string" && is(node as Drawn)) as Drawn[];
  const named = (node: Drawn) => (node.props["aria-label"] as string | undefined) ?? textOf(node);
  const buttons = () => all((node) => node.type === "button").map(named);
  return {
    asked,
    all,
    buttons,
    /** The app connects to `gatewayId`, with these subscriptions. */
    async connectTo(gatewayId: string, accounts: GatewayAccount[]) {
      state = {
        ...state,
        connection: { ...state.connection, gatewayId },
        accounts: { ...state.accounts, accounts },
      };
      await settle(() => listeners.forEach((listener) => listener()));
    },
    /** What the part marked `testId` says; null where there is none. */
    says(testId: string) {
      const [part] = all((node) => node.props["data-testid"] === testId);
      return part ? textOf(part) : null;
    },
    async press(name: string) {
      const button = all((node) => node.type === "button" && named(node) === name)[0];
      if (!button) throw new Error(`No button "${name}" in ${JSON.stringify(buttons())}`);
      await settle(() => (button.props.onClick as (event: object) => void)({}));
    },
    async type(text: string) {
      const field = all((node) => node.type === "input" && node.props.inputMode === "numeric")[0]!;
      await settle(() =>
        (field.props.onChange as (event: object) => void)({ target: { value: text } }),
      );
    },
  };
}

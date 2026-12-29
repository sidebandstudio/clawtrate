// What a bot team's chat calls a bot that was deleted: the name its team recorded for that very bot,
// marked as removed, and no name where none is recorded. Made-up bots.
import {
  initialState,
  type Bot,
  type BotTeam,
  type ClawtrateBridge,
  type ClawtrateState,
  type OpenChat,
  type TeamItem,
} from "@clawtrate/core";
import { createElement } from "react";
import { expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext } from "../src/cards/context.tsx";
import { TeamChatContext } from "../src/team-chat/context.ts";
import { TeamRow } from "../src/team-chat/TeamRows.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

const bot = (id: string, name: string) => ({ id, name, isDefault: false }) as Bot;
const lark = bot("lark", "Lark");
const team = (members: BotTeam["members"]): BotTeam => ({
  ...{ id: "shop", name: "Shop", goal: null, leadBotId: "lark", example: null },
  ...{ revision: 1, route: "open", chatKey: "chat", members },
});
const LARK = { botId: "lark", role: "" };

const ask = {
  ...{ taskKey: "reeds", botId: "reed", at: 1, runId: "run", messageId: null },
  text: "Count the shelf",
  stand: {
    ...{ taskKey: "reeds", botId: "reed", state: "stopped", actions: 0, run: null },
    asked: { at: 1, runId: "run", messageId: null },
  },
};
const row = (id: string, part: unknown) =>
  ({ id, timestamp: 1, blocks: [], team: part }) as unknown as TeamItem;
const ROWS = [
  row("asked", { kind: "asked", asks: [ask] }),
  row("ended", { kind: "ended", ask }),
  row("stopped", {
    kind: "stopped",
    rows: [{ botId: "reed", taskKey: "reeds", runId: "r", was: "queued", row: null }],
  }),
];

/** The rows as the chat draws them, their words and what they are called to a screen reader. */
async function drawn(bots: Bot[], teams: BotTeam[]): Promise<string> {
  const state = { ...initialState, bots, botTeams: teams } as ClawtrateState;
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
  } as unknown as ClawtrateBridge;
  const view = {
    ...{ chat: { items: ROWS } as unknown as OpenChat, entries: [], taskKey: "chat", lead: lark },
    ...{ botIds: ["lark", "reed"], goTo() {}, holdPlace() {}, found: null },
  };
  const env = { taskKey: "chat", bot: lark, bots, openTask: null, runOf: () => undefined };
  let tree!: Renderer;
  await act(async () => {
    tree = create(
      createElement(
        BridgeProvider,
        { bridge } as never,
        createElement(
          CardEnvContext.Provider,
          { value: env as never },
          createElement(
            TeamChatContext.Provider,
            { value: view },
            ROWS.map((item) => createElement(TeamRow, { key: item.id, item })),
          ),
        ),
      ),
    );
  });
  const hosts = tree.root.findAll(({ type }) => typeof type === "string");
  return hosts.flatMap((node) => [textOf(node), String(node.props["aria-label"] ?? "")]).join("\n");
}

it("#6682: a deleted helper keeps its recorded name, marked removed, on the request and on how it ended", async () => {
  const words = await drawn([lark], [team([LARK, { botId: "reed", role: "", removed: "Reed" }])]);
  expect(words).toContain("Lark asked Reed (removed)");
  expect(words).toContain("Reed (removed)'s run for this message was stopped before it replied.");
  expect(words).toContain("Cancelled before it started");
  expect(words).not.toContain("A removed bot");
});

it("#6682: the name is the same bot's by its id, never another's, and with none recorded none is said", async () => {
  // Another removed bot of the team, a live one with the helper's old name, and a team that has none.
  const others = [LARK, { botId: "wren", role: "", removed: "Wren" }];
  for (const teams of [[team(others)], []]) {
    const words = await drawn([lark, bot("reed-2", "Reed")], teams);
    expect(words).toContain("Lark asked A removed bot");
    expect(words).not.toContain("Wren");
    expect(words).not.toContain("Reed");
  }
});

it("#6682: Undo brings the plain name back, and the request it stopped stays stopped", async () => {
  const words = await drawn(
    [lark, bot("reed", "Reed")],
    [team([LARK, { botId: "reed", role: "" }])],
  );
  expect(words).toContain("Lark asked Reed");
  expect(words).not.toContain("removed");
  expect(words).toContain("Reed's run for this message was stopped before it replied.");
});

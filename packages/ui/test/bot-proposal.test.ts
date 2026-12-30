// The card of a new bot a bot suggested: who may set it up, what its button opens, and what it says
// once a bot was made from it or a newer suggestion took its place. Every name is invented.
import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type EngineLine as Line,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { SetUpSuggested } from "../src/bots/BotProposal.tsx";
import type { SuggestedBot } from "../src/bots/first-request.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { EngineLine } from "../src/EngineLine.tsx";

// The renderer the phone app's tests use, taken from where it is installed.
type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAllByType(type: string): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as { create(element: unknown): Renderer; act(work: () => void): void };

type Proposed = Extract<Line, { kind: "bot-proposed" }>;
const JOB = "Plans the week around what is on it.";
const SUGGESTED: Proposed = {
  ...{ kind: "bot-proposed", botId: "ada", proposalId: "p1", name: "Maple", job: JOB },
  receipt: null,
};
const MADE: Proposed = {
  ...SUGGESTED,
  receipt: { botId: "willow", name: "Willow", createdAt: 10 },
};
const bot = (id: string, name: string, createdAt = 10) =>
  ({ id, name, createdAt, role: "", status: "idle" }) as unknown as Bot;
const words = (each: Instance | string): string =>
  typeof each === "string" ? each : each.children.map(words).join("");

let drawn: Renderer | undefined;
afterEach(() => act(() => drawn?.unmount()));

/** The card in Ada's chat, after `lines`, as a person who may make bots has it. */
function card(
  line: Proposed,
  {
    told = {},
    env = {},
    bots = [],
    after = [],
  }: {
    told?: Partial<ConnectionState>;
    env?: Partial<CardEnv>;
    bots?: Bot[];
    after?: Proposed[];
  } = {},
) {
  const connection: ConnectionState = {
    ...{ ...initialState.connection, status: "connected", engine: true, gatewayId: "engine" },
    ...{ canOperate: true, canManage: true, scopes: ["read", "operate", "manage"] },
    ...told,
  };
  const state: ClawtrateState = { ...initialState, connection, bots: [bot("ada", "Ada"), ...bots] };
  const sent: BridgeCommand[] = [];
  const bridge = {
    info: { kind: "desktop", version: "0.1.0" },
    getState: () => state,
    subscribe: () => () => {},
    send: async (command: BridgeCommand) => void sent.push(command),
    invoke: async (command: BridgeCommand) => void sent.push(command),
  } as unknown as ClawtrateBridge;
  const opened: SuggestedBot[] = [];
  const chats: string[] = [];
  const items = [line, ...after].map((engineLine, at) => ({
    ...{ id: `m${at}`, messageId: `m${at}`, role: "system", blocks: [], engineLine },
  }));
  const shown = {
    ...{ connection, connected: true, transcript: { items } },
    openTask: (botId: string) => chats.push(botId),
    ...env,
  } as unknown as CardEnv;
  act(() => {
    drawn = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(CardEnvContext.Provider, {
          value: shown,
          children: createElement(SetUpSuggested.Provider, {
            value: (suggested) => opened.push(suggested),
            children: createElement(EngineLine, { line, bot: "Ada", messageId: "m0" }),
          }),
        }),
      }),
    );
  });
  const buttons = drawn!.root.findAllByType("button");
  const press = (name: string) => {
    const button = buttons.find((each) => words(each) === name)!;
    act(() => (button.props.onClick as () => void)());
  };
  return { text: words(drawn!.root), buttons: buttons.map(words), press, opened, chats, sent };
}

describe("the card of a new bot a bot suggested", () => {
  it("#5686: it has the name and the job, and Set it up opens New bot with both, sending nothing", () => {
    const { text, buttons, press, opened, sent } = card(SUGGESTED);
    expect(text).toBe(`New bot: Maple${JOB}Set it up`);
    expect(buttons).toEqual(["Set it up"]);
    press("Set it up");
    const proposal = { messageId: "m0", proposalId: "p1" };
    expect(opened).toEqual([{ name: "Maple", job: JOB, proposal, on: "engine" }]);
    expect(sent).toEqual([]);
  });

  it("#5686: once made it names the bot as the person called it, opens it, and can't be used again", () => {
    const { text, buttons, press, chats } = card(MADE, { bots: [bot("willow", "Willow")] });
    expect(text).toBe("Willow is readyOpen");
    expect(buttons).toEqual(["Open"]);
    press("Open");
    expect(chats).toEqual(["willow"]);
    // That bot removed since: it was made, with nothing to open and still nothing to set up.
    expect(card(MADE)).toMatchObject({ text: "Created Willow.", buttons: [] });
  });

  it("#7431: Open follows a renamed bot and never a new bot with the same id and name", () => {
    const renamed = card(MADE, { bots: [bot("willow", "Fern")] });
    expect(renamed.text).toBe("Fern is readyOpen");
    renamed.press("Open");
    expect(renamed.chats).toEqual(["willow"]);
    const replacement = card(MADE, { bots: [bot("willow", "Willow", 11)] });
    expect(replacement).toMatchObject({ text: "Created Willow.", buttons: [] });
    const older = { ...MADE, receipt: { botId: "willow", name: "Willow" } };
    expect(card(older, { bots: [bot("willow", "Willow")] })).toMatchObject({
      text: "Created Willow.",
      buttons: [],
    });
  });

  it("#5686: with a newer suggestion in the chat, the earlier one says what it was and has no button", () => {
    const { text, buttons } = card(SUGGESTED, { after: [{ ...SUGGESTED, proposalId: "p2" }] });
    expect(text).toBe("Ada suggested a bot called Maple.");
    expect(buttons).toEqual([]);
  });

  it("#5686: someone who can't make a bot sees who can, and another person's chat has no button", () => {
    const member = card(SUGGESTED, { told: { canManage: false } });
    expect(member.text).toContain("Only an Owner or a Manager can make a bot.");
    expect(member.buttons).toEqual([]);
    const theirs = card(SUGGESTED, { env: { othersChat: true } });
    expect(theirs.text).toBe(`New bot: Maple${JOB}`);
    expect(theirs.buttons).toEqual([]);
  });
});

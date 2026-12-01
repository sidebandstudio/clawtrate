// A bot's main conversation after a request for a new bot (#1444, F-628): "Made <Bot>" with
// Open and Undo, Undo gone once the bot was written to, and the plain line when none was made.
import {
  initialState,
  type ClawtrateBridge,
  type ClawtrateState,
  type NewBotLine,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { NewBotLines, OPEN, UNDO } from "../src/bots/NewBotLine.tsx";

const juniper = {
  id: "clawtrate-main-bot",
  name: "Juniper",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: true,
};
const line = (over: Partial<NewBotLine> = {}): NewBotLine => ({
  botId: juniper.id,
  run: "run-1",
  stamp: { gatewayId: "gateway-a", target: 1 },
  status: "made",
  name: "Wren",
  job: "Keeps my reading list.",
  made: "wren",
  createdAt: 1_700,
  reason: null,
  error: null,
  folderMade: true,
  stays: false,
  filesKept: false,
  ...over,
});

const render = (lines: NewBotLine[], over: Partial<ClawtrateState> = {}) =>
  renderFor(juniper, lines, over);

function renderFor(bot: typeof juniper, lines: NewBotLine[], over: Partial<ClawtrateState> = {}) {
  const base = initialState;
  const state: ClawtrateState = {
    ...base,
    connection: { ...base.connection, gatewayId: "gateway-a" },
    botRequests: lines,
    bots: [juniper, { ...juniper, id: "pip", name: "Pip", isDefault: false }],
    ...over,
  };
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    invoke: async () => ({}),
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(NewBotLines, { bot }),
    }),
  );
}

describe("F-628: Made, with Open and Undo", () => {
  it("F-628: a bot made says Made <Bot>, with Open, Undo and Close", () => {
    const html = render([line()]);
    expect(html).toContain("Made Wren");
    expect(html).toContain(`>${OPEN}</button>`);
    expect(html).toContain(`>${UNDO}</button>`);
    expect(html).toContain('aria-label="Close"');
  });

  it("F-628: Undo isn't offered once anybody has written to the bot made", () => {
    const html = render([line()], {
      transcripts: { "agent:wren:main": { items: [{}], outbox: [] } } as never,
    });
    expect(html).toContain("Made Wren");
    expect(html).not.toContain(`>${UNDO}</button>`);
  });

  it("F-628: a request that made nothing says why, with nothing to press but Close", () => {
    const html = render([
      line({ status: "refused", reason: "not-asked", made: null, createdAt: null }),
    ]);
    expect(html).toContain("No bot was made: only a message you send here can ask for one.");
    expect(html).not.toContain(`>${OPEN}</button>`);
    expect(html).not.toContain(`>${UNDO}</button>`);
  });

  it("F-628: another gateway's lines aren't shown", () => {
    expect(render([line({ stamp: { gatewayId: "gateway-b", target: 1 } })])).toBe("");
  });
});

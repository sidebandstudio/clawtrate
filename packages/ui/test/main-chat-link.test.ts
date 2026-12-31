import type { ClawtrateBridge } from "@clawtrate/core";
import { MAIN_CHAT_MARKDOWN } from "@clawtrate/engine/wire";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { Markdown } from "../src/Markdown.tsx";
import { wordsToCopy } from "../src/words-to-copy.ts";

it("#8638: a reply opens only its own listed main chat, never a name or command from Markdown", () => {
  const bot = { id: "pip", name: "Pip", createdAt: 1 };
  const side = { botId: bot.id, key: "side" };
  const main = { botId: bot.id, key: "home", isMain: true };
  const connection = { engine: true, gatewayId: "mill", target: 1, status: "connected" };
  const state = {
    connection: { ...connection },
    bots: [bot],
    discovery: {},
    tasksByBot: { pip: [side, main] },
  };
  const bridge = { getState: () => state, subscribe: () => () => {} } as unknown as ClawtrateBridge;
  const env = {
    bot,
    connection,
    taskKey: "side",
    transcript: { sessionKey: "side" },
    openTask: () => {},
  } as unknown as CardEnv;
  const draw = (text: string = MAIN_CHAT_MARKDOWN, reply = true) =>
    renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(
          CardEnvContext.Provider,
          { value: env },
          createElement(Markdown, { text, reply }),
        ),
      }),
    );
  expect(draw("[Open chat with Jo](clawtrate-chat:main)")).toContain(
    ">Open chat with Pip</button>",
  );
  expect(draw(MAIN_CHAT_MARKDOWN, false)).not.toContain("<button");
  expect(draw("[Open chat](clawtrate-chat:main/jo)")).not.toContain("<button");
  expect(draw("[Open chat](clawtrate-chat:main?send=yes)")).not.toContain("<button");
  expect(draw("Pip makes bots only from its main chat.")).not.toContain("<button");
  state.connection.target++;
  expect(draw()).not.toContain("<button");
  state.connection.target--;
  state.tasksByBot.pip = [side];
  expect(draw()).not.toContain("<button");
  expect(draw()).toContain("The main chat isn’t available here.");
  const readOnly = { ...main, cantWrite: true };
  state.tasksByBot.pip = [side, readOnly];
  expect(draw()).toContain("The main chat is read-only here.");
  expect(draw()).not.toContain("<button");
  state.tasksByBot.pip = [side, { ...main, botId: "jo" }];
  expect(draw()).not.toContain("<button");
  state.tasksByBot.pip = [main];
  env.taskKey = "home";
  env.transcript = { ...env.transcript, sessionKey: "home" };
  expect(draw()).not.toContain("<button");
});

it("#8638: Copy gives the words of the link to the main chat without its address", () => {
  expect(wordsToCopy(`Ask me there. ${MAIN_CHAT_MARKDOWN}`)).toBe("Ask me there. Open main chat");
});

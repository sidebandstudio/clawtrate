// What a waiting message asks when it can't run on what it was sent for, and what its Send sends.
// Every bot, plan and computer is made up.
import {
  initialState,
  type Bot,
  type BotBinding,
  type ClawtrateBridge,
  type ClawtrateState,
  type GatewayAccount,
  type OutgoingMessage,
  type Task,
  type WorkMachine,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { askedWhere } from "../src/bots/works-on-words.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { ShelfRow } from "../src/Composer.tsx";

const WORK = { agent: "codex", subscriptionId: "work", name: "Work" };
const MILL: WorkMachine = { id: "m1", name: "Old mill", connected: true, lastSeenAt: 0 };
const accounts = [
  { id: "codex:codex", provider: "codex", label: "Default" },
  { id: "codex:spare", provider: "codex", label: "Spare" },
] as GatewayAccount[];
const on = (account: string) => ({
  accounts,
  bindings: [{ botId: "ada", account }] as BotBinding[],
});
const ada = (extra: Partial<Bot> = {}) => ({ id: "ada", name: "Ada", ...extra }) as Bot;
const studio = { computer: "Studio" };

it("#6726: a waiting message asks by both names, and its Send names what was shown", () => {
  expect(askedWhere(WORK, ada(), on("codex:spare"), [], studio)).toEqual({
    line: "This was meant for Codex\u00a0·\u00a0Work. Send it with Codex\u00a0·\u00a0Spare instead?",
    send: { account: "codex:spare", worksOn: null },
  });
  // An app that isn't told of computers claims nothing of where the bot works.
  expect(askedWhere(WORK, ada(), on("codex:codex"), undefined, studio)).toEqual({
    line: "This was meant for Codex\u00a0·\u00a0Work. Send it with Codex instead?",
    send: { account: "codex:codex" },
  });
});

it("#6726: a waiting message names the computers when its bot works on another", () => {
  const { line, send } = askedWhere(
    WORK,
    ada({ worksOn: "m1" }),
    on("codex:codex"),
    [MILL],
    studio,
  );
  expect(line).toBe(
    "This was meant for Codex\u00a0·\u00a0Work on Studio. Send it with Codex on Old mill instead?",
  );
  expect(send).toEqual({ account: "codex:codex", worksOn: "m1" });
});

it("#6726: a waiting message tells two computers apart where their names are hidden or unknown", () => {
  const told = { agent: "codex", subscriptionId: "codex", name: null, worksOn: "m1" };
  const apart =
    "This was meant for Codex on another computer. Send it with Codex on the computer Ada works on now instead?";
  // This app isn't told of computers.
  expect(askedWhere(told, ada(), on("codex:codex"), undefined, studio)).toEqual({
    line: apart,
    send: { account: "codex:codex" },
  });
  // Neither is in its list any more.
  expect(askedWhere(told, ada({ worksOn: "m2" }), on("codex:codex"), [], studio).line).toBe(apart);
  expect(askedWhere(told, ada(), on("codex:codex"), [MILL], studio).line).toBe(
    "This was meant for Codex on Old mill. Send it with Codex on Studio instead?",
  );
});

it("#6726: a waiting message whose bot runs on nothing offers no Send", () => {
  expect(askedWhere(WORK, ada(), on("codex:gone"), [], studio)).toEqual({
    line: "This was meant for Codex\u00a0·\u00a0Work. To send it, choose what Ada runs on.",
    send: null,
  });
});

const row = (message: Partial<OutgoingMessage>, more: { closed?: boolean } = {}) => {
  const state: ClawtrateState = {
    ...initialState,
    bots: [ada()],
    tasksByBot: { ada: [{ key: "0198-beds" } as Task] },
    accounts: { ...initialState.accounts, ...on("codex:spare") },
  };
  const bridge = { getState: () => state, subscribe: () => () => {} } as unknown as ClawtrateBridge;
  const waiting = {
    ...{ id: "m1", text: "Which bed is dry?", mode: "queue", status: "queued", runId: null },
    ...{ messageSeq: null, leftAt: null, createdAt: 1, error: null, attachments: [] },
    ...message,
  } as OutgoingMessage;
  const html = renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(ShelfRow, {
        message: waiting,
        taskKey: "0198-beds",
        ...{ stopping: false, asking: false, steers: true, engine: true, ...more },
        ...{ act: () => {}, onTakenBack: () => {}, onNotice: () => {} },
      }),
    }),
  );
  return {
    html,
    buttons: [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((each) => each[1]),
  };
};

it("#6726: the row of a message that asks offers Send, Edit and Cancel, and no way past the question", () => {
  const asks = row({ meantFor: WORK });
  expect(asks.html).toContain("This was meant for Codex\u00a0·\u00a0Work. Send it with");
  expect(asks.html).toContain("Which bed is dry?");
  expect(asks.buttons).toEqual(["Send", "Edit", "Cancel"]);
  expect(row({ meantFor: WORK, cantChange: true }).buttons).toEqual([]);
  expect(row({ meantFor: WORK }, { closed: true }).buttons).toEqual(["Edit", "Cancel"]);
  const waits = row({});
  expect(waits.html).toContain("Sends when it");
  expect(waits.buttons).toEqual(["Edit", "Tell it now", "Cancel"]);
  // The run goes on something else than this was sent for.
  expect(row({ apart: true }).buttons).toEqual(["Edit", "Cancel"]);
});

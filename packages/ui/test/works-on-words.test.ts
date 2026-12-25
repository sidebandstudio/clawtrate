// What moving a bot to a computer whose Clawtrate is too old for its Ask first list says, and a bot's
// line on the page of the computer it works on. Every name is made up.
import type { Bot, WorkMachine } from "@clawtrate/core";
import { expect, it } from "vitest";
import { moveSheet } from "../src/bots/works-on-words.ts";
import { MACHINES_WORDS } from "../src/setup/machine-words.ts";

const MAIL = "mcp__mail__send";
const sheet = (bot: Partial<Bot>, tooOldToAsk?: string[]) => {
  const agent = { agent: "claude", state: "ready", ...(tooOldToAsk && { tooOldToAsk }) } as const;
  const studio: WorkMachine = {
    ...{ id: "m1", name: "Studio", connected: true, lastSeenAt: 0 },
    agents: [agent],
  };
  const { states, canMove } = moveSheet({
    bot: { id: "otto", name: "Otto", ...bot },
    to: "m1",
    machines: [studio],
    accounts: { accounts: [], bindings: [] },
    connection: { computer: "this Mac", canManage: true },
    picked: undefined,
  });
  return { states, canMove };
};
const refused = (what: string) => ({
  states: [
    `Clawtrate on Studio is too old to ask first about ${what}. Update it there, then choose it.`,
  ],
  canMove: false,
});

it("#2531: a computer too old to ask first about what is on the bot's list can't be chosen, and says which, up to two", () => {
  const all = ["connected", "shell", "web"];
  expect(sheet({ askFirst: ["shell"] }, all)).toEqual(refused("running programs"));
  expect(sheet({ askFirst: ["shell", MAIL] }, all)).toEqual(
    refused("running programs and using mail to send"),
  );
  expect(sheet({ askFirst: ["shell", "web", MAIL] }, all)).toEqual(
    refused("everything on Otto's list"),
  );
  // Only what that one is too old for counts.
  expect(sheet({ askFirst: ["shell", "web", MAIL] }, ["shell", "web"])).toEqual(
    refused("running programs and using the web"),
  );
});

it("#2531: a computer that can ask about the bot's whole list, or a bot with nothing left to ask there, is moved to", () => {
  const goes = { states: [], canMove: true };
  expect(sheet({ askFirst: ["shell", MAIL] })).toEqual(goes);
  expect(sheet({}, ["connected", "shell", "web"])).toEqual(goes);
  expect(sheet({ askFirst: ["mcp__clawtrate__make_bot", MAIL] }, ["shell", "web"])).toEqual(goes);
  const rules = { deny: ["shell"], status: { deny: { shell: "enforced" } } };
  expect(sheet({ askFirst: ["shell"], rules }, ["shell"])).toEqual(goes);
});

it("#2531: a bot on its computer's page says whether it asks and how many of its routines are on, and no more than is known", () => {
  const { botLine } = MACHINES_WORDS;
  expect(botLine("ask", 2)).toBe("Asks before changes · 2 routines on");
  expect(botLine("full", 1)).toBe("Works without asking · 1 routine on");
  expect(botLine("ask")).toBe("Asks before changes");
  expect(botLine(undefined)).toBe("");
  expect(botLine("ask", 2, "Kiro")).toBe("Kiro decides by itself when it asks · 2 routines on");
  expect(botLine("full", 0, "Kiro")).toBe("Kiro decides by itself when it asks");
});

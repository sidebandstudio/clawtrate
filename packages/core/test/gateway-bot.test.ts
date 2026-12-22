// The gateway's own bot (F-562): which bots a person sees and picks from, and
// "Show the gateway's own bot" through the client, off by default and kept by the host.

import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";
import { gatewayBotHidden, listedBots, listedTasks } from "../src/gateway-bot.ts";
import type { Bot, Task } from "../src/types.ts";

/**
 * Bots as the gateway listed them, its default first. `ownerless`: the gateway named no owner
 * (`selectionRequired`), so its default is only its first bot.
 */
const listed = (defaultId: string | null, ids: string[], ownerless = false): Bot[] =>
  ids.map((id) => ({
    id,
    name: id,
    emoji: null,
    avatarUrl: null,
    theme: null,
    model: null,
    isDefault: id === defaultId,
    ...(ownerless && id === defaultId ? { ownerless: true } : {}),
  }));
// The gateway's default is "atlas", and a bot whose id is "main" is an ordinary one. The default
// is recognized by `isDefault` alone.
const roster = () => listed("atlas", ["atlas", "main", "pip"]);

function task(botId: string, status: Task["status"]): Task {
  return {
    key: `agent:${botId}:dashboard:1`,
    botId,
    sessionId: null,
    title: "A task",
    preview: null,
    updatedAt: 100,
    status,
    unread: false,
  };
}

const ids = (bots: { id: string }[]) => bots.map((bot) => bot.id);
const list = (bots: Bot[], tasksByBot: Record<string, Task[]>, show: boolean) =>
  listedBots({ bots, tasksByBot, showGatewayBot: show });

describe("F-562: the gateway's own bot", () => {
  it("F-562: is left out while another bot exists, recognized by the gateway's defaultId and not by a name", () => {
    const bots = roster();
    expect(ids(list(bots, {}, false))).toEqual(["main", "pip"]);
    expect(bots.filter((bot) => gatewayBotHidden(bot, bots, false)).map((bot) => bot.id)).toEqual([
      "atlas",
    ]);
  });

  it("F-562: shows when it is the only bot", () => {
    const bots = listed("atlas", ["atlas"]);
    expect(ids(list(bots, {}, false))).toEqual(["atlas"]);
    expect(gatewayBotHidden(bots[0]!, bots, false)).toBe(false);
  });

  it("F-562: shows, first as the gateway lists it, with the switch on", () => {
    const bots = roster();
    expect(ids(list(bots, {}, true))).toEqual(["atlas", "main", "pip"]);
    expect(bots.some((bot) => gatewayBotHidden(bot, bots, true))).toBe(false);
  });

  it("F-562: shows while one of its tasks waits on the person, and leaves once nothing waits", () => {
    const bots = roster();
    const waiting = { atlas: [task("atlas", "done"), task("atlas", "waiting")] };
    expect(ids(list(bots, waiting, false))).toEqual(["atlas", "main", "pip"]);
    // Still left out by the rule: it shows only for what waits.
    expect(gatewayBotHidden(bots[0]!, bots, false)).toBe(true);
    const answered = { atlas: [task("atlas", "running")] };
    expect(ids(list(bots, answered, false))).toEqual(["main", "pip"]);
    // Another bot waiting brings nothing back.
    expect(ids(list(bots, { pip: [task("pip", "waiting")] }, false))).toEqual(["main", "pip"]);
  });

  it("F-562: a gateway that reports selectionRequired has no bot of its own: its first bot, named as defaultId, stays listed", () => {
    // As OpenClaw 2026.10.6 answers for an explicit roster with no owner: `defaultId` is the
    // first configured bot.
    const bots = listed("main", ["main", "atlas", "pip"], true);
    expect(ids(list(bots, {}, false))).toEqual(["main", "atlas", "pip"]);
    expect(bots.some((bot) => gatewayBotHidden(bot, bots, false))).toBe(false);
    // With an owner (selectionRequired false), the rule holds again.
    const owned = roster();
    expect(ids(list(owned, {}, false))).toEqual(["main", "pip"]);
  });

  it("F-562: the tasks every count and task search reads leave out the bot's tasks while it is out of view", () => {
    const bots = roster();
    const tasksByBot = { atlas: [task("atlas", "done")], pip: [task("pip", "done")] };
    expect(Object.keys(listedTasks({ bots, tasksByBot, showGatewayBot: false }))).toEqual(["pip"]);
    expect(listedTasks({ bots, tasksByBot, showGatewayBot: true })).toBe(tasksByBot);
    // Waiting, its tasks count again, as the bot is listed again.
    const waiting = { ...tasksByBot, atlas: [task("atlas", "waiting")] };
    expect(Object.keys(listedTasks({ bots, tasksByBot: waiting, showGatewayBot: false }))).toEqual([
      "atlas",
      "pip",
    ]);
  });

  it("F-562: a gateway's own bot with an id an object inherits, such as constructor, is still left out", () => {
    const bots = listed("constructor", ["constructor", "pip"]);
    expect(ids(list(bots, {}, false))).toEqual(["pip"]);
  });

  it("F-562: a gateway that names no default leaves every bot listed", () => {
    const bots = listed(null, ["main", "pip"]);
    expect(ids(list(bots, {}, false))).toEqual(["main", "pip"]);
  });
});

describe("F-562: Show the gateway's own bot", () => {
  it("F-562: the bridge takes the command with a flag and nothing else", () => {
    expect(parseBridgeCommand({ type: "setShowGatewayBot", on: true })).toEqual({
      type: "setShowGatewayBot",
      on: true,
    });
    expect(() => parseBridgeCommand({ type: "setShowGatewayBot", on: "yes" })).toThrow(
      "invalid gateway bot setting",
    );
  });
});

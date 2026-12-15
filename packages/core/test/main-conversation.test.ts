import { describe, expect, it } from "vitest";
import {
  botMainConversation,
  botMainConversationKey,
  makeBotMainChat,
  mapSessionRow,
  tasksUnderBot,
  type Bot,
  type Task,
} from "../src/index.ts";

function task(key: string, extra: Record<string, unknown> = {}): Task {
  return mapSessionRow({ key, updatedAt: 1, ...extra })!;
}

describe("a bot's main conversation (docs/design/bot-opens-main.md)", () => {
  it("is the row the gateway marks main", () => {
    const main = task("agent:marlow:main");
    const tasks = [task("agent:marlow:dashboard:0001"), main];
    expect(botMainConversationKey("marlow", tasks)).toBe("agent:marlow:main");
    expect(botMainConversation("marlow", tasks)).toBe(main);
  });

  it("is the row marked main even when its key is another", () => {
    // `session.scope: "global"` files it under `global` for the bot; a row that says so is it.
    const marked = task("global", { agentId: "marlow", isMain: true });
    expect(botMainConversationKey("marlow", [marked])).toBe("global");
  });

  it("is the row the gateway classifies as main, whatever its key, and is not one of its tasks", () => {
    const classified = task("agent:marlow:home", { agentId: "marlow", classification: "main" });
    expect(classified.isMain).toBe(true);
    expect(botMainConversationKey("marlow", [classified])).toBe("agent:marlow:home");
    expect(tasksUnderBot([classified])).toEqual([]);
  });

  it("is never another bot's main row", () => {
    expect(botMainConversationKey("pip", [task("agent:marlow:main")])).toBe("agent:pip:main");
  });

  it("is a stand-in at the bot's own key when the gateway lists none, with nothing made", () => {
    const tasks = [task("agent:pip:dashboard:0001")];
    expect(botMainConversationKey("pip", tasks)).toBe("agent:pip:main");
    expect(botMainConversationKey("pip", undefined)).toBe("agent:pip:main");
    const standIn = botMainConversation("pip", tasks);
    expect(standIn).toMatchObject({ key: "agent:pip:main", botId: "pip", isMain: true });
    expect(tasks).toHaveLength(1);
  });

  it("is left out of the tasks listed under the bot, which keep their order", () => {
    const tasks = [
      task("agent:marlow:dashboard:0002"),
      task("agent:marlow:main"),
      task("agent:marlow:dashboard:0001"),
    ];
    expect(tasksUnderBot(tasks).map((each) => each.key)).toEqual([
      "agent:marlow:dashboard:0002",
      "agent:marlow:dashboard:0001",
    ]);
    expect(tasksUnderBot([task("agent:marlow:main")])).toEqual([]);
  });
});

describe("F-726: a make_bot call that failed outside its bot's main chat", () => {
  const otto: Bot = {
    id: "otto",
    name: "Otto",
    emoji: null,
    avatarUrl: null,
    theme: null,
    model: null,
    isDefault: false,
  };
  const main: Task = { ...task("main-1", { agentId: "otto" }), botId: "otto", isMain: true };
  const other: Task = { ...task("task-2", { agentId: "otto" }), botId: "otto" };
  const state = { bots: [otto], tasksByBot: { otto: [main, other] } };
  const failed = { toolName: "clawtrate: make_bot", status: "failed" as const };

  it("points to the bot's main chat, whichever program named the call", () => {
    expect(makeBotMainChat(failed, "task-2", state)).toEqual({ bot: otto, key: "main-1" });
    const claude = { ...failed, toolName: "mcp__clawtrate__make_bot" };
    expect(makeBotMainChat(claude, "task-2", state)).toEqual({ bot: otto, key: "main-1" });
  });

  it("points nowhere from the main chat, for another tool or outcome, or once the bot is gone", () => {
    expect(makeBotMainChat(failed, "main-1", state)).toBeNull();
    expect(makeBotMainChat({ ...failed, status: "done" }, "task-2", state)).toBeNull();
    expect(
      makeBotMainChat({ ...failed, toolName: "clawtrate: start_task" }, "task-2", state),
    ).toBeNull();
    expect(makeBotMainChat({ ...failed, toolName: "other: make_bot" }, "task-2", state)).toBeNull();
    expect(makeBotMainChat(undefined, "task-2", state)).toBeNull();
    expect(makeBotMainChat(failed, "task-2", { ...state, bots: [] })).toBeNull();
  });
});

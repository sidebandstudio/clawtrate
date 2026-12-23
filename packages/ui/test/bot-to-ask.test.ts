// Whom Settings › Bot teams asks for a bot team (`botToAsk`).
import type { Bot, Task } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { botToAsk } from "../src/settings/BotTeams.tsx";

const bot = (id: string, more: Partial<Bot> = {}) => ({ id, name: id, ...more }) as Bot;
const chat = (updatedAt: number, more: Partial<Task> = {}) => ({ updatedAt, ...more }) as Task;

describe("Describe a team", () => {
  it("#4322: asks the bot whose chat was open last, else the one the person's newest chat is with", () => {
    const bots = [bot("pip"), bot("june"), bot("otto")];
    const chats = {
      pip: [chat(1)],
      june: [chat(5)],
      // A routine's run, a task another bot started, and a chat only a routine wrote in since.
      otto: [
        chat(9, { routine: { id: "r", name: "Plan", at: 9 } }),
        chat(8, { startedByBot: "pip" }),
        chat(7, { activityAt: 2 }),
      ],
    };
    expect(botToAsk(bots, chats, "otto")?.id).toBe("otto");
    expect(botToAsk(bots, chats, null)?.id).toBe("june");
    expect(botToAsk(bots, {}, null)?.id).toBe("pip");
  });

  it("#4322: asks none that works on another computer, where a bot can't propose one", () => {
    const away = bot("pip", { worksOn: "studio" });
    expect(botToAsk([away, bot("june")], {}, "pip")?.id).toBe("june");
    expect(botToAsk([away], {}, "pip")).toBeUndefined();
  });
});

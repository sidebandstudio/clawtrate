// The skills a bot works without while it asks first, as `bot.skills.unused` answers them.
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { botReaders, UNUSED_LOOK_MS } from "../src/bots/work.ts";
import { recordPath, testRecord } from "./helpers.ts";

afterEach(() => void vi.useRealTimers());

function setUp(
  bot: { agent?: string; permissions?: string; works_on?: string },
  look: (folder: string) => Promise<readonly string[]>,
) {
  const path = recordPath();
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  const { agent = "claude", permissions = "ask", works_on = null } = bot;
  db.prepare("UPDATE bots SET agent = ?, permissions = ?, works_on = ? WHERE id = 'bot-1'").run(
    ...[agent, permissions, works_on],
  );
  db.close();
  const unusedSkills = vi.fn(look);
  const read = botReaders({ record, botsRoot: "/bots", unusedSkills })["bot.skills.unused"]!;
  const ask = (botId: unknown) => read({ botId }, new AbortController().signal);
  return { ask, unusedSkills };
}

describe("the skills a bot works without while it asks first", () => {
  it("#5080: are named for a bot on Claude Code here that asks first, and for no other", async () => {
    const asks = setUp({}, async () => ["paths"]);
    expect(await asks.ask("bot-1")).toEqual({ value: { names: ["paths"] } });
    expect(asks.unusedSkills).toHaveBeenCalledWith(join("/bots", "bot-1"));
    for (const id of ["bot-2", undefined]) expect(await asks.ask(id)).toHaveProperty("refused");
    for (const bot of [{ agent: "codex" }, { permissions: "full" }, { works_on: "machine-1" }]) {
      const other = setUp(bot, async () => ["paths"]);
      expect(await other.ask("bot-1")).toEqual({ value: { names: [] } });
      expect(other.unusedSkills).not.toHaveBeenCalled();
    }
  });

  it("#5080: are none when the look fails or takes too long", async () => {
    const fails = setUp({}, () => Promise.reject(new Error("no")));
    expect(await fails.ask("bot-1")).toEqual({ value: { names: [] } });
    vi.useFakeTimers();
    const slow = setUp({}, () => new Promise(() => {}));
    const answer = slow.ask("bot-1");
    await vi.advanceTimersByTimeAsync(UNUSED_LOOK_MS);
    expect(await answer).toEqual({ value: { names: [] } });
  });

  it("#5080: are looked for once at a time, and anew once that look is over", async () => {
    const done: ((names: string[]) => void)[] = [];
    const slow = setUp({}, () => new Promise((resolve) => done.push(resolve)));
    const both = [slow.ask("bot-1"), slow.ask("bot-1")];
    expect(slow.unusedSkills).toHaveBeenCalledTimes(1);
    done[0]!(["paths"]);
    expect(await Promise.all(both)).toEqual([1, 2].map(() => ({ value: { names: ["paths"] } })));
    void slow.ask("bot-1");
    expect(slow.unusedSkills).toHaveBeenCalledTimes(2);
    done[1]!([]);
  });
});

import { describe, expect, it } from "vitest";
import { ScriptedAgent } from "../src/index.ts";
import { forConversation, turnText } from "../src/context.ts";

const HISTORY = "<task-history>\nThe person asked for a page.\n</task-history>";
const NOTE = "<clawtrate-note>\nToday is Monday.\n</clawtrate-note>";

describe("the conversation so far in a turn's text", () => {
  it("comes first, then the note, then the person's words", () => {
    const text = turnText({ text: "try again", history: HISTORY, context: NOTE }, []);
    expect(text).toBe(`${HISTORY}\n\n${NOTE}\n\ntry again`);
    expect(turnText({ text: "try again", context: NOTE }, [])).toBe(`${NOTE}\n\ntry again`);
  });

  it("is left out for a conversation that went on, and kept for a new one", () => {
    const input = { text: "try again", history: HISTORY };
    expect(forConversation(input, true)).toEqual({ text: "try again" });
    expect(forConversation(input, false)).toBe(input);
  });

  it("reaches a scripted session's program only when its conversation is new", async () => {
    const turns = [[{ type: "say" as const, pieces: ["Ok."] }]];
    const turn = { turnId: "t1", text: "try again", history: HISTORY, files: [] };
    for (const [opened, gone, given] of [
      [{}, false, true],
      [{ resumeSessionId: "s-1" }, false, false],
      [{ resumeSessionId: "s-1" }, true, true],
    ] as const) {
      const agent = new ScriptedAgent({ turns, sessionId: "s-2", gone });
      const session = await agent.openSession({
        cwd: "/tmp",
        instructions: "",
        env: {},
        ...opened,
      });
      const events: unknown[] = [];
      session.subscribe((event) => events.push(event));
      await session.startTurn(turn);
      expect(agent.prompts[0]?.startsWith(HISTORY)).toBe(given);
      expect(events[0]).toMatchObject(
        gone ? { conversationGone: true, agentSessionId: "s-2" } : {},
      );
      await session.close();
    }
  });
});

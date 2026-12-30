// What a bot team's open chat says of who works (#4322), and what a screen reader hears of it.
import {
  openChat,
  type Bot,
  type TeamAtWork,
  type TeamMember,
  type TeamMemberState,
  type Transcript,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { runOf } from "../../engine-client/src/fold/runs.ts";
import { teamAtRows } from "../src/team-chat/at-team.tsx";
import { atWorkSaid, fewNames, memberWord, teamSaid } from "../src/team-chat/words.ts";

const name = (id: string) => id[0]!.toUpperCase() + id.slice(1);
const work = (states: Record<string, TeamMemberState>, alone = false): TeamAtWork => ({
  ...{ alone, startedAt: 1 },
  members: Object.entries(states).map(([botId, state]) => ({ botId, state, at: null, row: null })),
});
const heard = (
  atWork: TeamAtWork | null,
  lastAnswer: string | null = null,
  stops = 0,
  ends = 0,
  more: { answers?: number; halted?: Record<string, string> } = {},
) => ({
  ...{ atWork, lastAnswer, stops, ends, answers: more.answers ?? 0 },
  halted: new Map(Object.entries(more.halted ?? {})),
});

describe("the words of a bot team's open chat", () => {
  it("#4322: names three bots, and of more the first two and how many", () => {
    expect(fewNames(["June", "Otto", "Marlow"])).toBe("June, Otto and Marlow");
    expect(fewNames(["June", "Otto", "Marlow", "Wren"])).toBe("June, Otto and 2 more");
  });

  it("#4322: names only as many bots as have room, and never cuts a name", () => {
    const long = ["Otto of Nearby Home Prices", "Ada for Mortgages and Rates", "Basil"];
    expect(fewNames(long)).toBe("Otto of Nearby Home Prices and 2 more");
  });

  it('#4322: "@" lists the bots of the chat, the lead first, and tasks only once something is typed', () => {
    const bots = ["june", "pip", "otto"].map((id) => ({ id, name: name(id) }) as Bot);
    const rows = [
      { kind: "bot", name: "Wren", insert: "@Wren", botId: "wren" },
      { kind: "task", name: "Seed order", insert: "@Seed order" },
    ] as unknown as Parameters<typeof teamAtRows>[0];
    const listed = (query: string) =>
      teamAtRows(rows, ["pip", "june", "gone"], ["pip", "june"], bots, query).map((row) => [
        row.name,
        row.description,
      ]);
    expect(listed("")).toEqual([
      ["Pip", "Leads, and answers when nobody is named"],
      ["June", "Only June answers"],
    ]);
    expect(listed("s").at(-1)).toEqual(["Seed order", undefined]);
  });

  it('#6678: "@" in an earlier Team chat marks who left the team, the lead too, and says it still leads there', () => {
    const bots = ["june", "pip"].map((id) => ({ id, name: name(id) }) as Bot);
    const listed = (members: string[]) =>
      teamAtRows([], ["pip", "june"], members, bots, "").map((row) => row.description);
    expect(listed(["otto"])).toEqual([
      "Not in this team. Still leads here, and answers when nobody is named",
      "Not in this team. Only June answers",
    ]);
    // One that only leads no more is on the team.
    expect(listed(["june", "pip"])).toEqual([
      "Leads, and answers when nobody is named",
      "Only June answers",
    ]);
  });

  it("#4322: says who needs you first, then who works, then what is done, and nothing of a lead that waits", () => {
    const all = { pip: "waiting", june: "answered", otto: "needs", wren: "working" } as const;
    expect(atWorkSaid(work(all), name)).toBe("Otto needs you. Wren is working. June has answered.");
    expect(atWorkSaid(work({ pip: "working", june: "failed" }), name)).toBe(
      "Pip is working. June couldn't answer.",
    );
  });

  it("#4322: a screen reader hears each change once, then only who is still at it", () => {
    const start = heard(work({ pip: "working" }));
    const asked = heard(work({ pip: "waiting", june: "working", otto: "working" }));
    const one = heard(work({ pip: "waiting", june: "answered", otto: "working" }));
    expect(teamSaid(start, asked, name)).toBe("Pip asked June and Otto.");
    expect(teamSaid(asked, one, name)).toBe("June has answered. Otto is still working.");
    expect(teamSaid(one, one, name)).toBeNull();
    const failed = work({ pip: "waiting", june: "failed", otto: "working" });
    failed.members[1]!.usedUp = true;
    expect(teamSaid(asked, heard(failed), name)).toBe("June couldn't answer: its plan is used up.");
    const all = heard(work({ pip: "working", june: "answered", otto: "answered" }));
    expect(teamSaid(all, heard(null, "a1"), name)).toBe("Pip has answered, after June and Otto.");
    expect(teamSaid(asked, heard(null, null, 1), name)).toBe("Asked the team to stop.");
    const alone = heard(work({ june: "working" }, true));
    expect(teamSaid(alone, heard(null, null, 0, 0, { answers: 1 }), name)).toBe(
      "June has answered.",
    );
    // Its task was deleted, say: nobody hears that it answered.
    expect(teamSaid(alone, heard(null), name)).toBeNull();
    expect(teamSaid(heard(work({ june: "working" }, true)), heard(null, null, 0, 1), name)).toBe(
      "June couldn't answer.",
    );
  });

  it("#7894: a screen reader follows the named bot's exact run on another computer, even without a final answer", () => {
    const taskKey = "t-june";
    const botId = "june";
    const transcript = {
      sessionKey: "chat",
      runs: [],
      interSession: [],
      items: [
        {
          id: "ask",
          role: "user",
          timestamp: 1,
          blocks: [],
          handedTo: { taskKey, botId, state: "open" },
        },
        {
          id: "stop",
          role: "system",
          timestamp: 2,
          blocks: [],
          teamStopped: [{ taskKey, botId, runId: "one", was: "working" }],
        },
      ],
    } as unknown as Transcript;
    const report = (status: "running" | "finished" | "stopped" | "failed", id = "one") => {
      const run = runOf(
        {
          id,
          taskId: taskKey,
          status,
          worksOn: "spare",
          stopRequested: true,
          startedAt: 1,
          endedAt: status === "running" ? null : 3,
          failureKind: status === "failed" ? "machine-away" : null,
        } as Parameters<typeof runOf>[0],
        [],
        [],
        null,
      );
      const chat = openChat(transcript, "pip", {
        entries: [],
        asked: [
          {
            taskKey,
            botId,
            asked: { at: 1, runId: null, messageId: "ask" },
            actions: 1,
            state: status === "finished" ? "answered" : status === "running" ? "working" : status,
            run,
          },
        ],
      });
      const stop = chat.items.find((item) => item.team?.kind === "stopped")!.team!;
      if (stop.kind !== "stopped") throw new Error("Missing Stop card");
      return { ...heard(chat.atWork, null, 1), stop: stop.rows };
    };
    const working = report("running");
    expect(teamSaid(heard(null), working, name)).toBe("Asked June to stop.");
    expect(teamSaid(working, working, name)).toBeNull();
    expect(teamSaid(working, report("finished"), name)).toBe("June finished.");
    expect(teamSaid(working, report("stopped"), name)).toBe("June stopped.");
    for (const unknown of [report("failed"), report("finished", "retry")])
      expect(teamSaid(heard(null), unknown, name)).toBe("Asked June to stop.");
  });

  it("#4322: a bot stopped in its own chat is heard to be stopped, never to have answered", () => {
    const stopped = "June's run for this message was stopped before it replied.";
    const over = heard(null, null, 0, 0, { halted: { "t-june": "june" } });
    expect(teamSaid(heard(work({ june: "working" }, true)), over, name)).toBe(stopped);
    // Asked by a lead that had said all it had to say.
    expect(teamSaid(heard(work({ pip: "waiting", june: "working" })), over, name)).toBe(stopped);
    const still = heard(work({ pip: "waiting", june: "stopped", otto: "working" }), null, 0, 0, {
      halted: { "t-june": "june" },
    });
    const asked = heard(work({ pip: "waiting", june: "working", otto: "working" }));
    expect(teamSaid(asked, still, name)).toBe(stopped);
    expect(teamSaid(still, still, name)).toBeNull();
  });

  it("#4322: the opened list says whom the lead waits for, and why a bot couldn't answer", () => {
    const member = (state: TeamMemberState, more: Partial<TeamMember> = {}): TeamMember => ({
      ...{ botId: "june", state, at: null, row: null },
      ...more,
    });
    const clock = () => "2:02 PM";
    expect(memberWord(member("waiting"), ["Otto"], clock)).toBe("Waiting for Otto");
    expect(memberWord(member("answered", { at: 5 }), [], clock)).toBe("Answered 2:02 PM");
    expect(memberWord(member("failed", { usedUp: true }), [], clock)).toBe("Plan used up");
    expect(memberWord(member("failed"), [], clock)).toBe("Couldn't answer");
  });
});

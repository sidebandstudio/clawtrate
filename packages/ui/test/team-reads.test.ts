// What a bot team's open chat reads of the engine (#4322): when there is something to read, which
// tasks it is about, and how much of it is held.
import type { ClawtrateBridge, ClawtrateState, Task, TeamAsked, TeamEntry } from "@clawtrate/core";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import {
  changedTasks,
  entriesMayDiffer,
  MAX_TEAM_ENTRIES,
  MAX_TEAM_ENTRY_CHARS,
  teamSignal,
  useTeamRead,
  waitsElsewhere,
  withEntries,
} from "../src/team-chat/reads.ts";
import { act, create, setUpRailWorld } from "./rail-harness.ts";

setUpRailWorld();

const answer = (n: number, text = "Said."): TeamEntry =>
  ({ id: `e${n}`, kind: "answer", at: n, n, botId: "otto", taskKey: `t${n}`, text }) as TeamEntry;
const task = (key: string, status = "running", more: object = {}) => ({
  ...{ key, status, updatedAt: 1 },
  ...more,
});
const state = (tasks: object[], connection: object = {}, items: object[] = []) =>
  ({
    connection: {
      ...{ status: "connected", botTeamOpen: true, gatewayId: "g", connectedAt: 5 },
      ...connection,
    },
    transcripts: { chat: { items, runs: [] } },
    tasksByBot: { otto: tasks },
  }) as unknown as ClawtrateState;
const signal = (of: ClawtrateState, known: string[] = ["t1"]) =>
  teamSignal(of, "chat", new Set(known));

describe("the reads of a bot team's open chat", () => {
  it("#4322: a change to a bot's other tasks is nothing to read, and one to a task of the chat is", () => {
    const before = signal(state([task("t1"), task("other")]));
    expect(signal(state([task("t1"), task("other", "done", { updatedAt: 9 })]))).toBe(before);
    const now = signal(state([task("t1", "done", { updatedAt: 9 }), task("other")]))!;
    expect(now).not.toBe(before);
    expect(changedTasks(before, now)).toEqual(["t1"]);
  });

  it("#4322: a bot the chat didn't begin with is read of as any other", () => {
    const rex = (status: string) => {
      const now = state([task("t1")]);
      return signal(
        { ...now, tasksByBot: { ...now.tasksByBot, rex: [task("t9", status)] } } as never,
        [...["t1", "t9"]],
      )!;
    };
    expect(changedTasks(rex("running"), rex("waiting"))).toEqual(["t9"]);
    expect(changedTasks(rex("waiting"), rex("done"))).toEqual(["t9"]);
  });

  it("#4322: a bot waits elsewhere in a task not asked for here, on a request or a card from Slack", () => {
    const elsewhere = (...tasks: object[]) => waitsElsewhere(tasks as Task[], new Set(["t1"]));
    const slack = { seq: 1, stands: "post", service: "slack", place: "#desk", at: 1 };
    expect(elsewhere(task("t1", "waiting"), task("other"))).toBe(false);
    expect(elsewhere(task("t1", "waiting"), task("other", "waiting"))).toBe(true);
    const card = task("other", "done", { serviceWaits: [slack] });
    expect(elsewhere(task("t1", "waiting"), card)).toBe(true);
    const going = task("other", "done", { serviceWaits: [{ ...slack, stands: "posting" }] });
    expect(elsewhere(task("t1", "waiting"), going)).toBe(false);
  });

  it("#4322: a request that comes or is settled is a change of its task", () => {
    const before = signal(state([task("t1", "waiting", { openRequests: ["r1", "r2"] })]));
    const now = signal(state([task("t1", "waiting", { openRequests: ["r2"] })]))!;
    expect(changedTasks(before, now)).toEqual(["t1"]);
  });

  it("#4322: a bot named by a message is read of, also before its task is listed", () => {
    const named = [{ handedTo: { taskKey: "t2" } }];
    const before = signal(state([task("t1")]));
    const sent = signal(state([task("t1")], {}, named))!;
    expect(changedTasks(before, sent)).toEqual(["t2"]);
    expect(changedTasks(sent, signal(state([task("t1"), task("t2")], {}, named))!)).toEqual(["t2"]);
  });

  it("#4322: a new connection is read whole again, and without one or on an older engine nothing is", () => {
    const before = signal(state([task("t1")]));
    expect(changedTasks(before, signal(state([task("t1")], { connectedAt: 6 }))!)).toBeNull();
    expect(changedTasks(null, before!)).toBeNull();
    expect(signal(state([task("t1")], { status: "reconnecting" }))).toBeNull();
    expect(signal(state([task("t1")], { botTeamOpen: false }))).toBeNull();
  });

  it("#4322: only an answer or a request is a reason to read what was said", () => {
    const stands = (state: TeamAsked["state"]) => ({ state }) as TeamAsked;
    expect(entriesMayDiffer(undefined, stands("working"))).toBe(false);
    expect(entriesMayDiffer(stands("queued"), stands("working"))).toBe(false);
    expect(entriesMayDiffer(stands("working"), stands("answered"))).toBe(true);
    expect(entriesMayDiffer(stands("waiting"), stands("working"))).toBe(true);
  });

  it("#4322: what is held has its bound in entries and in characters, and the oldest give way", () => {
    const many = Array.from({ length: MAX_TEAM_ENTRIES + 5 }, (_, n) => answer(n + 1));
    const held = withEntries(many.slice(0, 300), many.slice(295));
    expect(held.entries).toHaveLength(MAX_TEAM_ENTRIES);
    expect(held.entries[0]!.id).toBe("e6");
    expect(held.dropped).toEqual({ at: 6, n: 6 });
    const long = "x".repeat(MAX_TEAM_ENTRY_CHARS / 2);
    expect(withEntries([answer(1, long), answer(2, long)], [answer(3, long)]).entries).toEqual([
      answer(2, long),
      answer(3, long),
    ]);
    // An entry read again is in place of what it was.
    expect(withEntries([answer(1, "Asks"), answer(2)], [answer(1, "Allowed")])).toEqual({
      ...{ entries: [answer(1, "Allowed"), answer(2)], dropped: null },
    });
  });
});

it("#8001: deleting helper tasks in another window leaves only the answers the team chat kept", async () => {
  const listeners = new Set<() => void>();
  let current = state([task("t1", "done"), task("t2", "done"), task("t3", "done")]);
  const question = { id: "q", kind: "question", at: 0, n: 0, taskKey: "t1" } as TeamEntry;
  const first = [question, answer(1, "Whole answer"), answer(2), answer(3)];
  const copy = answer(1, "Short copy");
  let shown: readonly TeamEntry[] = [];
  const bridge = {
    getState: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async invoke({ type, startedKey }: { type: string; startedKey?: string }) {
      const listed = new Set(current.tasksByBot.otto!.map(({ key }) => key));
      const asked = ["t1", "t2", "t3"].map((taskKey) => ({
        taskKey,
        state: listed.has(taskKey) ? "answered" : "gone",
      }));
      if (type === "readTeamAsked") return { status: "read", asked };
      const kept = first.filter((entry) => listed.has(entry.taskKey));
      if (!listed.has("t1")) kept.unshift(copy);
      const entries = kept.filter((entry) => !startedKey || entry.taskKey === startedKey);
      return { status: "page", entries, earlier: null };
    },
  } as unknown as ClawtrateBridge;
  function Chat() {
    shown = useTeamRead(bridge, "chat", true, 0).entries;
    return null;
  }
  await act(async () => {
    create(createElement(Chat));
  });
  expect(shown).toEqual(first);
  const remove = async (...keys: string[]) => {
    await act(async () => {
      current = state(current.tasksByBot.otto!.filter(({ key }) => !keys.includes(key)));
      for (const listener of listeners) listener();
    });
  };
  await remove("t1");
  expect(shown).toEqual([copy, answer(2), answer(3)]);
  await remove("t2");
  expect(shown).toEqual([copy, answer(3)]);
});

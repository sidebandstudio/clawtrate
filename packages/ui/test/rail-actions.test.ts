import type { Bot, Task } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  isActive,
  neighbour,
  pinWords,
  sortTasksPinnedFirst,
  TASK_FAILED,
  TASK_SAID,
} from "../src/task-menu.ts";
import { arrange, toSidebar, type RosterPrefs } from "../src/roster.ts";
import { taskState } from "../src/run-state.ts";
import { summarize } from "../src/selection.ts";

const bot = (id: string, name: string): Bot => ({
  id,
  name,
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
});
const task = (key: string, change: Partial<Task> = {}): Task => ({
  key,
  botId: key.split(":")[1]!,
  sessionId: key,
  title: key,
  preview: null,
  updatedAt: 1,
  status: "done",
  unread: false,
  ...change,
});
const prefs = (change: Partial<RosterPrefs>): RosterPrefs => ({
  pinned: [],
  hidden: [],
  sort: "name",
  manual: [],
  sections: [],
  ...change,
});

describe("the rail's sections and task states", () => {
  it("F-016: sections follow the list, each in the chosen order, a pinned or hidden bot in neither", () => {
    const bots = [
      bot("a", "Atlas"),
      bot("b", "Bree"),
      bot("c", "Cato"),
      bot("d", "Dax"),
      bot("e", "Eve"),
    ];
    const arranged = arrange(
      bots,
      {},
      prefs({
        pinned: ["e"],
        hidden: ["d"],
        sections: [
          { name: "Work", bots: ["c", "b", "e"] },
          { name: "Gone", bots: ["d"] },
        ],
      }),
    );
    expect(arranged.pinned.map((each) => each.id)).toEqual(["e"]);
    expect(arranged.list.map((each) => each.id)).toEqual(["a"]);
    expect(arranged.sections).toEqual([{ name: "Work", bots: [bots[1], bots[2]] }]);
    expect(arranged.hidden.map((each) => each.id)).toEqual(["d"]);
  });

  it("F-014 F-016: this device's arrangement is the base of the gateway's first one", () => {
    expect(
      toSidebar(
        prefs({
          pinned: ["a"],
          hidden: ["b"],
          manual: ["c"],
          sections: [{ name: "W", bots: ["d"] }],
        }),
      ),
    ).toEqual({ pins: ["a"], hidden: ["b"], order: ["c"], sections: [{ name: "W", bots: ["d"] }] });
  });

  it("#2532: a task whose computer disconnected shows it until it is opened, never as failed", () => {
    const cut = task("agent:o:c", { status: "failed", cutOff: true, updatedAt: 5 });
    expect(taskState(cut, {}, null)).toBe("disconnected");
    expect(taskState(cut, { [cut.key]: 5 }, null)).toBeNull();
    expect(taskState(cut, {}, cut.key)).toBeNull();
    expect(summarize([cut], {}, null).state).toBe("disconnected");
    const failed = task("agent:o:f", { status: "failed", updatedAt: 4 });
    expect(summarize([cut, failed], {}, null).state).toBe("failed");
  });

  it("#5349: a run that failed while an earlier question waits shows on its row, and its bot still waits", () => {
    const asking = { requestId: "q", kind: "question" as const, prompt: "Which?", createdAt: 1 };
    const waits = { status: "waiting" as const, asking };
    const after = (status: "done" | "failed", more = {}) =>
      task("agent:o:w", { ...waits, lastRun: { id: "r2", status }, ...more });
    expect(taskState(after("failed"), {}, null)).toBe("failed");
    expect(summarize([after("failed")], {}, null).state).toBe("waiting");
    expect(taskState(after("done"), {}, null)).toBe("waiting");
    expect(taskState(after("failed", { cutOff: true }), {}, null)).toBe("waiting");
    expect(taskState(after("failed", { endedAs: "time-limit" }), {}, null)).toBe("waiting");
    // A later run asks now.
    const live = { asking: { ...asking, live: true as const } };
    expect(taskState(after("failed", live), {}, null)).toBe("waiting");
  });

  it("F-057: a stopped task shows its mark until it is opened; a queued one shows its own; the avatar takes stopped, not queued", () => {
    const stopped = task("agent:o:s", { status: "stopped", updatedAt: 5 });
    const queued = task("agent:o:q", { status: "queued" });
    expect(taskState(stopped, {}, null)).toBe("stopped");
    expect(taskState(stopped, { [stopped.key]: 5 }, null)).toBeNull();
    expect(taskState(stopped, {}, stopped.key)).toBeNull();
    expect(taskState(queued, {}, null)).toBe("queued");
    expect(summarize([queued], {}, null).state).toBeNull();
    expect(summarize([queued, stopped], {}, null).state).toBe("stopped");
    expect(summarize([stopped, task("agent:o:w", { status: "waiting" })], {}, null).state).toBe(
      "waiting",
    );
  });

  it("F-277 F-278: archiving or deleting an active task stops it first; focus goes to the next row, else the previous", () => {
    expect(isActive({ status: "running" })).toBe(true);
    expect(isActive({ status: "waiting" })).toBe(true);
    expect(isActive({ status: "queued" })).toBe(true);
    expect(isActive({ status: "done" })).toBe(false);
    const list = [task("agent:o:1"), task("agent:o:2"), task("agent:o:3")];
    expect(neighbour(list, "agent:o:2")).toBe("agent:o:3");
    expect(neighbour(list, "agent:o:3")).toBe("agent:o:2");
    expect(neighbour([list[0]!], "agent:o:1")).toBeNull();
  });

  it("sorts pinned tasks first and newest first within each group, and gives Pin/Unpin words", () => {
    const ordered = sortTasksPinnedFirst([
      task("agent:o:newest", { updatedAt: 30 }),
      task("agent:o:older-pin", { updatedAt: 10, pinned: true }),
      task("agent:o:main", { updatedAt: 5, isMain: true }),
      task("agent:o:mid", { updatedAt: 20 }),
      task("agent:o:newer-pin", { updatedAt: 25, pinned: true }),
    ]);
    expect(ordered.map((each) => each.key)).toEqual([
      "agent:o:main",
      "agent:o:newer-pin",
      "agent:o:older-pin",
      "agent:o:newest",
      "agent:o:mid",
    ]);
    expect(pinWords(false)).toBe("Pin");
    expect(pinWords(true)).toBe("Unpin");
    expect(TASK_SAID.pinned("Disk space")).toBe("Pinned Disk space.");
    expect(TASK_SAID.unpinned("Disk space")).toBe("Unpinned Disk space.");
    expect(TASK_FAILED.pin(true)).toBe("pin it");
    expect(TASK_FAILED.pin(false)).toBe("unpin it");
  });
});

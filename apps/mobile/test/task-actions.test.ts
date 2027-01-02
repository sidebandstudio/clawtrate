// What touching and holding a task offers on iPhone, apart from how it is drawn: the desktop's
// menu as packages/ui/src/task-menu.ts decides it, its words, the sheet, whether a sheet still
// belongs to its gateway, a rename's title, F-424's Main, and a deleted task's draft.
// held-tasks.test.ts draws them over the real client.

import type { ArchivedTask, Task } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { memoryStorage } from "./fixtures/waits.ts";
import {
  archivedMenuItems,
  deleteQuestion,
  stopAndSettleQuestion,
  taskMenuItems,
} from "../../../packages/ui/src/task-menu.ts";
import { FULL_SWIPE, fullSwipe, swipeOffset } from "../src/presentation/swipe.ts";
import { forgetDeletedTask } from "../src/deleted-task.ts";
import { createDrafts, DRAFTS_KEY } from "../src/drafts.ts";
import { createQuestionDrafts, questionKey } from "../src/question-drafts.ts";
import {
  archivedSheet,
  asLabel,
  heldTaskActions,
  mainFollows,
  heldArchived,
  heldListed,
  pendingRenames,
  replacedSince,
  sameTask,
  settleCircle,
  SETTLE_HOLD_MS,
  shownArchived,
  shownTitle,
  spokenTaskWords,
  stillGone,
  stillOn,
  taskMenu,
  type Renaming,
} from "../src/presentation/task-actions.ts";

const task = (change: Partial<Task> = {}): Task => ({
  key: "agent:otto:disk",
  botId: "otto",
  sessionId: "s-disk",
  title: "Disk space",
  preview: null,
  updatedAt: 1,
  status: "idle",
  unread: false,
  ...change,
});
/** A task as the engine lists it: its key and its session are its id. */
const dashboard = (change: Partial<Task> = {}) =>
  task({ key: "4b6f0c1e-disk", sessionId: "4b6f0c1e-disk", ...change });

describe("a held task's choices, as the desktop's menu decides them", () => {
  const listed = (task: Task, writes: boolean, liveWrite: boolean) =>
    heldTaskActions(task, writes, liveWrite, [task], true);

  it("F-056 F-022 F-277 F-278 F-648: the phone adds Regenerate name after Rename and Pin on an engine task and offers Copy link", () => {
    expect(taskMenuItems(task(), true)).toEqual([
      "rename",
      "pin",
      "mark",
      "copy",
      "archive",
      "delete",
    ]);
    expect(listed(dashboard(), true, true)).toEqual([
      "rename",
      "regenerate",
      "pin",
      "mark",
      "copy",
      "archive",
      "delete",
    ]);
    // As on the desktop on the engine, the task's key decides nothing: every one is Clawtrate's.
    expect(listed(task(), true, true)).toEqual([
      "rename",
      "regenerate",
      "pin",
      "mark",
      "copy",
      "archive",
      "delete",
    ]);
  });

  it("F-670: read access offers Copy link for a listed task", () => {
    expect(listed(dashboard(), false, false)).toEqual(["copy"]);
    expect(archivedMenuItems(false)).toEqual([]);
  });

  it("F-648: offers Regenerate name only on a connection the engine says is its own", () => {
    expect(heldTaskActions(dashboard(), true, true, [dashboard()], false)).toEqual([
      "rename",
      "mark",
      "copy",
      "archive",
      "delete",
    ]);
  });

  it("F-648: a sample bot's task, which has no session, offers no Regenerate name", () => {
    expect(listed(task({ key: "agent:otto:sample-disk", sessionId: null }), true, true)).toEqual([
      "rename",
      "pin",
      "mark",
      "copy",
      "archive",
      "delete",
    ]);
  });

  it("F-648: requires a live write grant (connected, with write) and a held session for Regenerate name", () => {
    expect(listed(dashboard(), true, false)).toEqual([
      "rename",
      "pin",
      "mark",
      "copy",
      "archive",
      "delete",
    ]);
    expect(listed(dashboard({ sessionId: null }), true, true)).toEqual([
      "rename",
      "pin",
      "mark",
      "copy",
      "archive",
      "delete",
    ]);
  });

  it("F-424 F-670 F-648: a bot's main task offers Copy link once the gateway lists it, and no Regenerate name", () => {
    const main = task({ key: "agent:otto:main", isMain: true });
    expect(listed(main, true, true)).toEqual(["copy"]);
    expect(heldTaskActions(main, true, true, [task()], true)).toEqual([]);
  });

  it("F-715: Pin and Unpin are offered on the engine where the connection writes, never on a gateway, read-only or main task", () => {
    const unpinned = task();
    const pinned = task({ pinned: true });
    const main = task({ key: "agent:otto:main", isMain: true });
    expect(heldTaskActions(unpinned, true, true, [unpinned], true)).toEqual([
      "rename",
      "regenerate",
      "pin",
      "mark",
      "copy",
      "archive",
      "delete",
    ]);
    expect(heldTaskActions(unpinned, true, true, [unpinned], false)).toEqual([
      "rename",
      "mark",
      "copy",
      "archive",
      "delete",
    ]);
    expect(heldTaskActions(unpinned, false, false, [unpinned], true)).toEqual(["copy"]);
    expect(heldTaskActions(main, true, true, [main], true)).toEqual(["copy"]);

    const titles = (shown: Task) =>
      taskMenu(shown, heldTaskActions(shown, true, true, [shown], true), false).rows.map(
        (row) => row.title,
      );
    expect(titles(unpinned)).toEqual([
      "Rename",
      "Regenerate name",
      "Pin",
      "Mark as unread",
      "Copy link",
      "Settle",
      "Delete…",
    ]);
    expect(titles(pinned)).toEqual([
      "Rename",
      "Regenerate name",
      "Unpin",
      "Mark as unread",
      "Copy link",
      "Settle",
      "Delete…",
    ]);
    expect(spokenTaskWords("pin", unpinned, false)).toBe("Pin");
    expect(spokenTaskWords("pin", pinned, false)).toBe("Unpin");
  });

  it("#3417: the menu: the whole title, each choice with its symbol, Delete destructive, and what Archive does when it doesn't ask", () => {
    const idle = dashboard({ title: "A long title that a row cuts short at the default size" });
    expect(taskMenu(idle, listed(idle, true, true), false)).toEqual({
      title: "A long title that a row cuts short at the default size",
      rows: [
        { id: "task:rename", title: "Rename", symbol: "pencil" },
        { id: "task:regenerate", title: "Regenerate name", symbol: "arrow.triangle.2.circlepath" },
        { id: "task:pin", title: "Pin", symbol: "pin" },
        { id: "task:mark-unread", title: "Mark as unread", symbol: "message.badge" },
        { id: "task:copy", title: "Copy link", symbol: "link" },
        {
          id: "task:archive",
          title: "Settle",
          symbol: "checkmark.circle",
          subtitle: "Find it again under Settled.",
        },
        { id: "task:delete", title: "Delete…", symbol: "trash", destructive: true },
      ],
    });
    // Unread, it is Mark as read; working, Settle asks first and its note says it ends the run; a
    // name on its way, Regenerate name is dimmed.
    const working = dashboard({ status: "running", unread: true, pinned: true });
    expect(taskMenu(working, listed(working, true, true), true, true).rows).toEqual([
      { id: "task:rename", title: "Rename", symbol: "pencil" },
      {
        id: "task:regenerate",
        title: "Regenerate name",
        symbol: "arrow.triangle.2.circlepath",
        disabled: true,
      },
      { id: "task:unpin", title: "Unpin", symbol: "pin.slash" },
      { id: "task:mark-read", title: "Mark as read", symbol: "message" },
      { id: "task:copy", title: "Copy link", symbol: "link" },
      {
        id: "task:stop-archive",
        title: "Stop and settle…",
        symbol: "checkmark.circle",
        subtitle: "Ends anything running in this task.",
      },
      { id: "task:delete", title: "Delete…", symbol: "trash", destructive: true },
    ]);
    for (const status of ["waiting", "queued"] as const)
      expect(taskMenu(task({ status }), ["archive"], false).rows[0]!.title).toBe(
        "Stop and settle…",
      );
    // The main task's menu has no Delete, so nothing destructive.
    const main = task({ key: "agent:otto:main", isMain: true });
    expect(taskMenu(main, listed(main, true, true), false)).toEqual({
      title: "Disk space",
      rows: [{ id: "task:copy", title: "Copy link", symbol: "link" }],
    });
  });

  it("an archived task's sheet: Restore, then Delete in red", () => {
    const archived: ArchivedTask = {
      key: "agent:otto:old",
      botId: "otto",
      sessionId: "s-old",
      title: "Old work",
      preview: null,
      archivedAt: 5,
      updatedAt: 4,
    };
    expect(archivedSheet(archived, archivedMenuItems(true))).toEqual({
      title: "Old work",
      message: "Settled",
      options: ["Reopen", "Delete…", "Cancel"],
      cancelButtonIndex: 2,
      destructiveButtonIndex: 1,
    });
  });

  it("F-277 F-278: the questions are the desktop's", () => {
    expect(stopAndSettleQuestion("Disk space", "Otto")).toEqual({
      title: "Stop and settle “Disk space”?",
      body: ["Otto is still working on this task. Settling it will stop this run."],
      confirm: "Stop and settle",
    });
    expect(deleteQuestion("Disk space", "Otto", true)).toEqual({
      title: "Delete “Disk space”?",
      body: [
        "This removes the task and its conversation from the gateway. It can't be undone. What Otto saved to memory during it stays.",
        "Its run is stopped first.",
      ],
      confirm: "Delete",
    });
    expect(deleteQuestion("Disk space", "Otto", false).body).toHaveLength(1);
  });
});

describe("a sheet bound to the gateway its list was read on", () => {
  it("stays while the same gateway is connected, or while a reconnect has it say who it is again", () => {
    const opened = { gatewayId: "gateway-a", target: 7 };
    expect(stillOn(opened, { gatewayId: "gateway-a", target: 7 })).toBe(true);
    expect(stillOn(opened, { gatewayId: null, target: 7 })).toBe(true);
    expect(stillOn({ gatewayId: null, target: 7 }, { gatewayId: "gateway-a", target: 7 })).toBe(
      true,
    );
  });

  it("goes once another gateway answers at the address, or the phone connects to another", () => {
    const opened = { gatewayId: "gateway-a", target: 7 };
    expect(stillOn(opened, { gatewayId: "gateway-b", target: 7 })).toBe(false);
    expect(stillOn(opened, { gatewayId: "gateway-a", target: 8 })).toBe(false);
    expect(stillOn(opened, { gatewayId: null, target: 8 })).toBe(false);
  });
});

describe("a rename's title", () => {
  const sending: Renaming = {
    key: "agent:otto:disk",
    sessionId: "s-disk",
    label: "Disk check",
    from: "Disk space",
    status: "sending",
  };

  it("F-056: the new name shows at once and stays until the list has it", () => {
    expect(shownTitle(task(), [sending])).toBe("Disk check");
    const sent = { ...sending, status: "sent" as const };
    expect(shownTitle(task(), [sent])).toBe("Disk check");
    expect(pendingRenames([sent], [task()])).toEqual([sent]);
    // The list caught up: the rename is let go.
    const caught = task({ title: "Disk check" });
    expect(shownTitle(caught, [sent])).toBe("Disk check");
    expect(pendingRenames([sent], [caught])).toEqual([]);
  });

  it("a rename made elsewhere after this one shows as it is", () => {
    const sent = { ...sending, status: "sent" as const };
    expect(shownTitle(task({ title: "Renamed on the desktop" }), [sent])).toBe(
      "Renamed on the desktop",
    );
    // While this phone's is on its way, its own name shows.
    expect(shownTitle(task({ title: "Renamed on the desktop" }), [sending])).toBe("Disk check");
    expect(pendingRenames([sending], [])).toEqual([sending]);
  });

  it("a rename waiting on its answer names only its session: another under the same key keeps its own title", () => {
    const replaced = task({ sessionId: "s-new", title: "Fresh start" });
    expect(shownTitle(replaced, [sending])).toBe("Fresh start");
    expect(shownTitle(replaced, [{ ...sending, status: "sent" }])).toBe("Fresh start");
    expect(shownTitle(task(), [sending])).toBe("Disk check");
  });

  it("a name is one line, trimmed, as the gateway keeps it", () => {
    expect(asLabel("  Disk\n check  ")).toBe("Disk check");
    expect(asLabel("   ")).toBe("");
  });
});

describe("after a task leaves the list", () => {
  it("F-424: the bot left with none gets its Main; one with another task doesn't", () => {
    expect(mainFollows({}, [task()], "agent:otto:disk")).toBe(true);
    expect(mainFollows({}, [], "agent:otto:disk")).toBe(true);
    expect(mainFollows({}, [task(), task({ key: "agent:otto:b" })], "agent:otto:disk")).toBe(false);
  });

  it("F-277: an archived task this phone restored or deleted goes from the group at once, until it is archived again", () => {
    const row = (archivedAt: number): ArchivedTask => ({
      key: "agent:otto:old",
      botId: "otto",
      sessionId: "s",
      title: "Old",
      preview: null,
      archivedAt,
      updatedAt: 1,
    });
    const gone = new Map([["agent:otto:old", 5]]);
    expect(shownArchived([row(5)], gone)).toEqual([]);
    expect(shownArchived([row(9)], gone)).toEqual([row(9)]);
    // A read that still lists it keeps it gone; one that doesn't lets that go.
    expect(stillGone(gone, [row(5)])).toBe(gone);
    expect(stillGone(gone, [])).toEqual(new Map());
  });
});

describe("a deleted task's draft", () => {
  it("F-278: goes with its unsent words, here and on the next launch; other tasks' stay", async () => {
    const storage = memoryStorage();
    const drafts = createDrafts(storage);
    await drafts.ready;
    // Words handed to core and not yet taken by the gateway, then a draft typed after them.
    drafts.hold("gateway-a|agent:otto:disk", "Sent before the delete");
    drafts.set("gateway-a|agent:otto:disk", "Check the disk");
    drafts.set("gateway-a|agent:otto:other", "Another draft");
    drafts.set("gateway-b|agent:otto:disk", "The same task on another gateway");
    expect(drafts.get("gateway-a|agent:otto:disk")).toBe("Check the disk");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const before = JSON.parse(storage.data.get(DRAFTS_KEY)!) as { held: Array<[string, string]> };
    expect(before.held).toEqual([["gateway-a|agent:otto:disk", "Sent before the delete"]]);
    drafts.drop("gateway-a|agent:otto:disk");
    expect(drafts.get("gateway-a|agent:otto:disk")).toBe("");
    expect(drafts.get("gateway-a|agent:otto:other")).toBe("Another draft");
    expect(drafts.get("gateway-b|agent:otto:disk")).toBe("The same task on another gateway");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const kept = JSON.parse(storage.data.get(DRAFTS_KEY)!) as {
      drafts: Record<string, string>;
      held: Array<[string, string]>;
    };
    expect(kept.drafts["gateway-a|agent:otto:disk"]).toBeUndefined();
    expect(kept.held).toEqual([]);
    // The next launch brings none of them back.
    const next = createDrafts(storage);
    await next.ready;
    expect(next.get("gateway-a|agent:otto:disk")).toBe("");
    expect(next.returned("gateway-a|agent:otto:disk")).toBe(false);
  });
});

describe("the session a choice was made on", () => {
  const archived = (change: Partial<ArchivedTask> = {}): ArchivedTask => ({
    key: "agent:otto:disk",
    botId: "otto",
    sessionId: "s-disk",
    title: "Disk space",
    preview: null,
    archivedAt: 5,
    updatedAt: 4,
    ...change,
  });

  it("a listed task is the same while its key has that session; Delete's and Stop and archive's answer also needs its run as the question said", () => {
    const held = heldListed(task());
    expect(sameTask(held, [task()], null)).toBe(true);
    expect(sameTask(held, [task({ sessionId: "s-new" })], null)).toBe(false);
    expect(sameTask(held, [], null)).toBe(false);
    expect(sameTask(held, [task({ status: "running" })], null)).toBe(true);
    expect(sameTask(held, [task({ status: "running" })], null, { active: true })).toBe(false);
    expect(
      sameTask({ ...held, active: true }, [task({ status: "running" })], null, { active: true }),
    ).toBe(true);
  });

  it("an archived task is the same while it is not listed again and the group, once read, has that session", () => {
    const held = heldArchived(archived());
    expect(sameTask(held, [], null)).toBe(true);
    expect(sameTask(held, [], [archived()])).toBe(true);
    expect(sameTask(held, [], [archived({ sessionId: "s-other" })])).toBe(false);
    expect(sameTask(held, [], [])).toBe(false);
    // Restored elsewhere.
    expect(sameTask(held, [task()], [archived()])).toBe(false);
  });

  it("F-278: after a confirmed delete, the key's row with another session is a replacement, kept with its words", () => {
    const held = heldListed(task());
    expect(replacedSince(held, [task({ sessionId: "s-new" })])).toBe(true);
    expect(replacedSince(held, [task()])).toBe(false);
    expect(replacedSince(held, [])).toBe(false);
  });

  it("VoiceOver's Archive says what the sheet says under its title; one that asks says so in its name", () => {
    expect(spokenTaskWords("archive", task(), false)).toBe("Settle: find it again under Settled.");
    expect(spokenTaskWords("archive", task({ status: "running" }), false)).toBe("Stop and settle…");
    expect(spokenTaskWords("mark", task(), true)).toBe("Mark as read");
  });
});

describe("a deleted task's question answers", () => {
  it("F-278: go with the task where its draft was, and a late outcome of one puts nothing back; another task's, and a new question's, stay", () => {
    const questions = createQuestionDrafts();
    const deleted = questionKey("gateway-a|agent:otto:disk", "q1");
    const other = questionKey("gateway-a|agent:otto:other", "q1");
    const elsewhere = questionKey("gateway-b|agent:otto:disk", "q1");
    for (const key of [deleted, other, elsewhere])
      questions.update(key, (was) => ({ ...was, choices: { route: { picked: [0] } } as never }));
    const drafts = createDrafts(memoryStorage());
    const files: string[] = [];
    forgetDeletedTask(
      { drafts, questions, attached: { drop: (draft) => void files.push(draft) } },
      { gatewayId: "gateway-a", target: 0 },
      "agent:otto:disk",
    );
    expect(files).toEqual(["gateway-a|agent:otto:disk"]);
    expect(questions.get(deleted).choices).toEqual({});
    expect(questions.get(other).choices).not.toEqual({});
    expect(questions.get(elsewhere).choices).not.toEqual({});
    // An answer to it that lands now puts nothing back.
    questions.update(deleted, (was) => ({ ...was, refused: "late" }));
    expect(questions.get(deleted).refused).toBeNull();
    // A task made again under the key asks its own questions, with ids of their own.
    const next = questionKey("gateway-a|agent:otto:disk", "q2");
    questions.update(next, (was) => ({ ...was, refused: "kept" }));
    expect(questions.get(next).refused).toBe("kept");
  });
});

describe("a deleted task's files sent before iOS ended the app", () => {
  it("F-278: the line saying they weren't kept goes with the task", async () => {
    const storage = memoryStorage({
      [DRAFTS_KEY]: JSON.stringify({
        drafts: {},
        held: [["gateway-a|agent:otto:disk", "", 2]],
        returned: [],
      }),
    });
    const drafts = createDrafts(storage);
    await drafts.ready;
    expect(drafts.lostFiles("gateway-a|agent:otto:disk")).toBe(true);
    drafts.drop("gateway-a|agent:otto:disk");
    expect(drafts.lostFiles("gateway-a|agent:otto:disk")).toBe(false);
  });
});

describe("the circle that settles a task (#3602)", () => {
  it("#3602: shows open, checked once tapped, the working ring while something runs, and nothing where it can't settle", () => {
    const offered = ["copy", "archive", "delete"] as const;
    expect(settleCircle(task(), offered, false)).toBe("open");
    expect(settleCircle(task(), offered, true)).toBe("checked");
    for (const status of ["running", "waiting", "queued"] as const)
      expect(settleCircle(task({ status }), offered, false)).toBe("busy");
    // A bot's Main and a read-only list offer no Settle, so no circle.
    expect(settleCircle(task(), ["copy"], false)).toBeNull();
    // A second tap has a second and a half to take it back.
    expect(SETTLE_HOLD_MS).toBe(1500);
  });

  it("#3602: a swipe most of the way across the row is a full swipe; part of the way only opens it", () => {
    const row = 360;
    expect(fullSwipe(-84, false, 84, row)).toBe(false);
    expect(fullSwipe(-row * FULL_SWIPE - 1, false, 84, row)).toBe(true);
    // From open, the row's own actions count toward it.
    expect(fullSwipe(-140, true, 84, row)).toBe(true);
    // Where a full swipe is offered the row follows the finger past its actions, never past itself.
    expect(swipeOffset(-200, false, 84, row)).toBe(-200);
    expect(swipeOffset(-500, false, 84, row)).toBe(-row);
    expect(swipeOffset(-200, false, 84)).toBe(-84);
  });
});

// The words of Delete bot… (delete-words.ts): whether it is offered, what goes
// and what stays for the box as it is, the shared-folder rule, and a result
// that says only what the gateway's answer and the bot list read after it
// established. Bots and folders are made up.
import {
  confirmMatches,
  confirmTargetOf,
  type BotDeleteOutcome,
  type BotDeleteRead,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  appsGoLine,
  changedLine,
  confirmLabel,
  deletedOnClose,
  deleteLines,
  deleteOffer,
  finalLine,
  finalUndoLine,
  putBackLaterLine,
  folderLabel,
  folderOption,
  newestOnly,
  LEFT_LINE,
  leadLine,
  listUnread,
  resultView,
  sharedLine,
  undoable,
  undoLine,
  waitingLine,
} from "../src/bots/delete-words.ts";

const read = (over: Partial<BotDeleteRead> = {}): BotDeleteRead => ({
  stamp: { gatewayId: "gateway-a", target: 1 },
  botId: "pip",
  listed: true,
  main: false,
  name: "Pip",
  nameDigest: "0".repeat(64),
  confirm: { text: "Pip", by: "name" },
  createdAt: 2,
  workspace: "/srv/claw/workspaces/pip",
  folder: "own",
  sharedWith: [],
  sharedOmitted: 0,
  ...over,
});

const answered = (over: Partial<Extract<BotDeleteOutcome, { kind: "answered" }>> = {}) =>
  ({
    kind: "answered",
    deleteFiles: true,
    removedBindings: 0,
    removed: [],
    removedOmitted: 0,
    missingOmitted: 0,
    failed: [],
    failedOmitted: 0,
    purgeFailed: false,
    listed: false,
    ...over,
  }) satisfies BotDeleteOutcome;

describe("Delete bot…: a team's lead", () => {
  it("#4322: the team stays and needs a new lead, and its chats go with the bot, however many", () => {
    const line = (chats: number) => leadLine("Pip", { team: "Real estate", chats });
    expect(line(0)).toBe("Pip leads the team Real estate. The team stays and needs a new lead.");
    expect(line(1)).toBe(
      "Pip leads the team Real estate. The team stays and needs a new lead, but its chat goes with Pip.",
    );
    expect(line(3)).toBe(
      "Pip leads the team Real estate. The team stays and needs a new lead, but its 3 chats go with Pip.",
    );
  });
});

describe("Delete bot…: who waits for the bot's answer", () => {
  it("#6680: names the bot that asked and its team, or only the bot outside a team", () => {
    expect(waitingLine("Moss", { bot: "Lark", by: "bot", team: "Shop" })).toBe(
      "Lark is waiting for Moss's answer in the team Shop, and won't get it.",
    );
    expect(waitingLine("Moss", { bot: "Lark", by: "bot", team: null })).toBe(
      "Lark is waiting for Moss's answer, and won't get it.",
    );
  });

  it("#6680: a person's own message to it is no bot's wait: the chat is what waits", () => {
    expect(waitingLine("Moss", { bot: "Lark", by: "chat", team: "Shop" })).toBe(
      "A chat of the team Shop is waiting for Moss's answer, and won't get it.",
    );
    expect(waitingLine("Moss", { bot: "Lark", by: "chat", team: null })).toBe(
      "A chat with Lark is waiting for Moss's answer, and won't get it.",
    );
  });
});

describe("Delete bot…: who may delete", () => {
  const connected = { status: "connected" as const, canManage: true };

  it("F-050: the Main Bot is never offered a delete, whatever the access", () => {
    expect(deleteOffer({ isDefault: true }, connected)).toBe("main");
    expect(deleteOffer({ isDefault: false }, connected)).toBe("ready");
  });

  it("F-050: a connection without admin is told why; offline is its own state", () => {
    expect(deleteOffer({ isDefault: false }, { ...connected, canManage: false })).toBe(
      "needs-admin",
    );
    expect(deleteOffer({ isDefault: false }, { status: "disconnected", canManage: true })).toBe(
      "offline",
    );
  });
});

describe("Delete bot…: what goes and what stays", () => {
  it("F-050: with the box clear, the folders stay and the gateway's own removals are listed", () => {
    const lines = deleteLines("Pip", read(), false);
    expect(lines.goes).toEqual([
      "Pip, with its settings and its place in your sidebar",
      "Its tasks",
      "Its routines and channel routes",
      "Approvals saved for its commands",
    ]);
    expect(lines.stays).toEqual([
      "Its workspace folder, with its files and memory",
      "Its own folder and its tasks' transcripts",
      "What Pip said in other bots' tasks",
    ]);
  });

  it("F-276: ticked, the workspace folder moves to what goes, with its path, never promised", () => {
    const lines = deleteLines("Pip", read(), true);
    expect(lines.goes).toContain(
      "Its workspace folder, with its files and memory, if no other bot uses it: /srv/claw/workspaces/pip",
    );
    expect(lines.goes).toContain(
      "Its own folder, which may hold its sign-ins, and its tasks' transcripts, if no other bot uses them",
    );
    expect(lines.stays).toEqual(["What Pip said in other bots' tasks"]);
    expect(folderOption("Pip", read())).toEqual({
      shown: true,
      enabled: true,
      line: "Folders go to the Trash on the gateway's machine. The gateway removes a folder only if no other bot uses it.",
    });
  });

  it("F-276: on the engine, the lists name only what the engine keeps for a bot: no channel routes, saved approvals or sign-ins, one folder, and its tasks and routines kept with the folder", () => {
    const engine = read({ workspace: null });
    const folder = "Its folder, with its job, instructions, memory, skills and files";
    const pip = "Pip, with its settings and its place in your sidebar";
    const said = "What Pip said in other bots' tasks";
    expect(deleteLines("Pip", engine, true, "this Mac")).toEqual({
      goes: [pip, "Its tasks, with the files sent in them", "Its routines", folder],
      stays: [said],
    });
    // With its folder kept, the engine only hides the bot: its tasks and routines stay in its
    // record, where the app can't bring them back.
    expect(deleteLines("Pip", engine, false, "this Mac")).toEqual({
      goes: [pip],
      stays: [
        "Its tasks, with the files sent in them, and its routines; the app can't bring them back",
        folder,
        said,
      ],
    });
    expect(folderLabel("this Mac")).toBe("Also remove this bot's folder");
    // The gateway's words stay its own.
    expect(folderLabel()).toBe("Also remove this bot's workspace folder");
    expect(deleteLines("Pip", read(), false).goes).toContain("Its routines and channel routes");
  });

  it("#7086: a bot on another computer keeps its working files there, with its folder here kept or not", () => {
    const engine = read({ workspace: null });
    const said = "What Pip said in other bots' tasks";
    const stays = (ticked: boolean, works?: string) =>
      deleteLines("Pip", engine, ticked, "this Mac", false, works).stays;
    expect(stays(true, "Studio")).toEqual(["Its working files on Studio", said]);
    expect(stays(false, "Studio").slice(-2)).toEqual(["Its working files on Studio", said]);
    for (const ticked of [true, false])
      expect(stays(ticked).join(" ")).not.toContain("working files");
  });

  it("#8093: the delete sheet keeps saved apps in its lists by default", () => {
    const apps = { count: 1, names: ["Workouts"], stay: true };
    const sheet = deleteLines("Pip", read({ apps, unsavedApps: 1 }), false, "this Mac");
    expect(sheet.stays[0]).toBe("Your saved app stays in Apps (Workouts).");
    expect(sheet.savedApps).toBeUndefined();
    expect(sheet.goes).toContain("1 unsaved app and its entries will be hidden.");
    expect(deleteLines("Pip", read({ unsavedApps: 1 }), true, "this Mac").goes).toContain(
      "1 unsaved app and all entries in it will be deleted. Saved apps stay in Apps.",
    );
  });

  it("#7785: saved apps stay whether the folder is kept or removed", () => {
    const apps = { count: 2, names: ["Workouts", "Shopping list"], stay: true };
    for (const ticked of [false, true]) {
      const lines = deleteLines("Pip", read({ apps }), ticked, "this Mac", false, "Studio", "lead");
      expect(lines.stays).toContain("Its working files on Studio");
      expect(lines.savedApps).toBe("Your 2 saved apps stay in Apps (Workouts, Shopping list).");
      expect(lines.stays).not.toContain(lines.savedApps);
      expect(lines.goes.join(" ")).not.toMatch(/apps?\b/);
    }
  });

  it("#7342: the question counts only unsaved apps and says which saved ones stay", () => {
    const apps = { count: 1, names: ["Workouts"], stay: true };
    const mixed = read({ apps, unsavedApps: 2 });
    const permanent = deleteLines("Pip", mixed, true, "this Mac", false, undefined, "lead");
    expect(permanent.goes).toContain("2 unsaved apps and all entries in them will be deleted.");
    expect(permanent.savedApps).toBe("Your saved app stays in Apps (Workouts).");
    expect(deleteLines("Pip", mixed, false, "this Mac", true).goes).toContain(
      "2 unsaved apps and their entries will be hidden.",
    );
    const unsaved = deleteLines(
      "Pip",
      read({ unsavedApps: 1 }),
      true,
      "this Mac",
      false,
      undefined,
      "lead",
    );
    expect(unsaved.goes).toContain("1 unsaved app and all entries in it will be deleted.");
    expect(unsaved.savedApps).toBe("Saved apps stay in Apps.");
  });

  it("#7014: on an older engine a bot's saved apps are among what goes, by their count and first names, with the folder kept or not; a bot without any keeps its lists", () => {
    const engine = read({ workspace: null });
    const line = "Its 2 apps go too, with everything kept in them: Workouts, Shopping list.";
    const withApps = { ...engine, apps: { count: 2, names: ["Workouts", "Shopping list"] } };
    const pip = "Pip, with its settings and its place in your sidebar";
    const goes = (removeFolder: boolean, undo = false) =>
      deleteLines("Pip", withApps, removeFolder, "this Mac", undo).goes;
    expect(goes(false)).toEqual([pip, line]);
    expect(
      deleteLines("Pip", withApps, false, "this Mac", false, undefined, "lead").savedApps,
    ).toBeUndefined();
    // Undo brings the apps back: they stand apart from the line of what it doesn't.
    expect(goes(false, true)).toEqual([
      pip,
      line,
      expect.stringMatching(/^Any access to your accounts, .*; Undo doesn't bring these back$/),
    ]);
    expect(goes(true)).toEqual([
      pip,
      "Its tasks, with the files sent in them",
      "Its routines",
      line,
      "Its folder, with its job, instructions, memory, skills and files",
    ]);
    for (const ticked of [false, true])
      expect(deleteLines("Pip", engine, ticked, "this Mac").goes.join(" ")).not.toMatch(/apps?\b/);
  });

  it("#7014: the line of a bot's apps says one as one, names three at most, and marks a name that could read as part of it", () => {
    expect(appsGoLine({ count: 1, names: ["Workouts"] })).toBe(
      "Its app goes too, with everything kept in it: Workouts.",
    );
    expect(appsGoLine({ count: 3, names: ["Workouts", "Shopping list", "Budget"] })).toBe(
      "Its 3 apps go too, with everything kept in them: Workouts, Shopping list, Budget.",
    );
    expect(appsGoLine({ count: 7, names: ["Workouts", "Shopping list", "Budget"] })).toBe(
      "Its 7 apps go too, with everything kept in them: Workouts, Shopping list, Budget and 4 more.",
    );
    expect(appsGoLine({ count: 2, names: ["Milk, eggs and bread", "2 more"] })).toBe(
      "Its 2 apps go too, with everything kept in them: “Milk, eggs and bread”, “2 more”.",
    );
  });

  it("F-276: a bot the gateway keeps no creation record for has no folder box, and says why", () => {
    const unrecorded = read({ createdAt: null });
    expect(folderOption("Pip", unrecorded)).toEqual({
      shown: false,
      enabled: false,
      line: "The gateway keeps no creation record for Pip, so Clawtrate asks the gateway to keep its files and workspace folder. You can remove them on the gateway itself.",
    });
    // Even with the box's state left ticked, the folder stays.
    const lines = deleteLines("Pip", unrecorded, true);
    expect(lines.goes.some((line) => line.startsWith("Its workspace folder"))).toBe(false);
    expect(lines.stays[0]).toBe("Its workspace folder, with its files and memory");
  });

  it("F-464: a folder whose sharing Clawtrate can't tell is not offered for removal", () => {
    const unknown = read({ folder: "unknown", workspace: null });
    expect(folderOption("Pip", unknown)).toMatchObject({ shown: true, enabled: false });
    expect(folderOption("Pip", unknown).line).toMatch(/can't offer to remove/);
    expect(deleteLines("Pip", unknown, true).goes.join(" ")).not.toMatch(/workspace folder/);
  });

  it("F-464: a folder another bot uses can't be removed, and says who uses it", () => {
    const shared = read({ folder: "shared", sharedWith: ["Marlow"] });
    expect(folderOption("Pip", shared)).toEqual({
      shown: true,
      enabled: false,
      line: "Also used by Marlow",
    });
    expect(sharedLine(shared)).toBe("Also used by Marlow");
    // Even with the box's state left ticked, the folder stays.
    const lines = deleteLines("Pip", shared, true);
    expect(lines.goes.some((line) => line.startsWith("Its workspace folder"))).toBe(false);
    expect(lines.stays[0]).toBe(
      "Its workspace folder, with its files and memory. Also used by Marlow.",
    );
    expect(sharedLine(read({ sharedWith: ["Marlow", "Otto"] }))).toBe(
      "Also used by Marlow and Otto",
    );
    expect(sharedLine(read({ sharedWith: ["Marlow", "Otto"], sharedOmitted: 2 }))).toBe(
      "Also used by Marlow, Otto and 2 more",
    );
    expect(sharedLine(read())).toBeNull();
  });
});

describe("Delete bot…: the result", () => {
  it("F-050 F-276: deleted is said on the gateway's answer, with what the list read after shows; each moved path is the answer's", () => {
    const view = resultView(
      "Pip",
      answered({
        removed: [
          { path: "/srv/claw/workspaces/pip", method: "trash" },
          { path: "/srv/claw/agents/pip", method: "missing" },
        ],
      }),
    )!;
    expect(view.title).toBe("Pip was deleted");
    expect(view.lines.map((line) => line.text)).toEqual([
      "The gateway no longer lists Pip.",
      "Moved to the Trash: /srv/claw/workspaces/pip",
      "Already gone: /srv/claw/agents/pip",
    ]);
    expect(view).toMatchObject({ check: false, tone: null });
    const listed = resultView("Pip", answered({ listed: true, listedAs: "Pip" }))!;
    expect(listed).toMatchObject({ title: "Pip was deleted", tone: "warn" });
    expect(listed.lines[0]).toEqual({
      text: "The gateway still lists a bot under the same id: Pip.",
      tone: "warn",
    });
    // The list says only that some bot has the id: it is named as the gateway names it now.
    expect(resultView("Pip", answered({ listed: true, listedAs: "Quill" }))!.lines[0]).toEqual({
      text: "The gateway still lists a bot under the same id: Quill.",
      tone: "warn",
    });
    expect(resultView("Pip", answered({ listed: null }))!.lines[0]!.text).toBe(
      "Clawtrate couldn't read the gateway's bot list to check.",
    );
  });

  it("F-050: with the box clear the result says Clawtrate asked to keep the folders, and names none", () => {
    const view = resultView("Pip", answered({ deleteFiles: false }))!;
    expect(view.lines.map((line) => line.text)).toEqual([
      "The gateway no longer lists Pip.",
      "Clawtrate asked the gateway to keep its folders.",
    ]);
  });

  it("F-276: a folder the gateway moved though asked to keep it is said first: where, and that it is in the Trash, not gone", () => {
    const view = resultView(
      "Pip",
      answered({
        deleteFiles: false,
        removed: [{ path: "/srv/claw/workspaces/pip", method: "trash" }],
      }),
    )!;
    expect(view.lines[0]).toEqual({
      text: "Clawtrate asked the gateway to keep Pip's folders, but it moved one to the Trash on its machine. It is in the Trash there, not gone.",
      tone: "danger",
    });
    expect(view.lines.map((line) => line.text)).toContain(
      "Moved to the Trash: /srv/claw/workspaces/pip",
    );
    expect(view.lines.map((line) => line.text)).not.toContain(
      "Clawtrate asked the gateway to keep its folders.",
    );
    // Past the cap, the count still says it.
    expect(
      resultView("Pip", answered({ deleteFiles: false, removedOmitted: 3 }))!.lines[0]!.text,
    ).toMatch(/moved 3 to the Trash on its machine\. They are in the Trash there, not gone\./);
  });

  it("F-276: paths past the cap are counted by what happened to them", () => {
    const lines = resultView(
      "Pip",
      answered({
        removed: [{ path: "/srv/claw/workspaces/pip", method: "trash" }],
        removedOmitted: 2,
        missingOmitted: 1,
      }),
    )!.lines.map((line) => line.text);
    expect(lines).toContain("And 2 more the gateway moved to the Trash.");
    expect(lines).toContain("And 1 more already gone.");
  });

  it("F-050: “deleted” is said only on the gateway's answer; a bot merely no longer listed is said to be that", () => {
    const lost = resultView("Pip", {
      kind: "unconfirmed",
      message: "it didn't answer in time",
      deleteFiles: false,
      listed: false,
    })!;
    expect(lost.title).toBe("Pip is no longer listed on this gateway");
    expect(lost.title).not.toMatch(/deleted/);
    expect(lost.lines.map((line) => line.text)).toContain(
      "What became of Pip's folder is the gateway's to say.",
    );
    expect(resultView("Pip", answered())!.title).toBe("Pip was deleted");
  });

  it("#7070: on the engine, a lost answer names the computer and never a gateway", () => {
    for (const listed of [false, null, true]) {
      const lost = resultView(
        "Pip",
        { kind: "unconfirmed", message: "it didn't answer in time", deleteFiles: false, listed },
        "this Mac",
      )!;
      const said = [lost.title, ...lost.lines.map((line) => line.text)];
      expect(said.join(" ")).not.toMatch(/gateway/i);
      if (listed === false)
        expect(said).toEqual([
          "Pip is no longer listed on this Mac",
          "This Mac didn't confirm the delete: it didn't answer in time",
          "Pip is no longer listed on this Mac.",
          "Clawtrate doesn't know what became of Pip's folder.",
        ]);
    }
    expect(listUnread("this Mac")).toBe("Couldn't read the bot list on this Mac");
    expect(listUnread()).toBe("Couldn't read the gateway's bot list");
  });

  it("F-050: a lost answer offers Check again, which only reads; nothing offers to send again", () => {
    const lost = resultView("Pip", {
      kind: "unconfirmed",
      message: "it didn't answer in time",
      deleteFiles: true,
      listed: true,
    })!;
    expect(lost).toMatchObject({ title: "The gateway didn't confirm the delete", check: true });
    expect(lost.lines[0]).toEqual({
      text: "The gateway didn't confirm the delete: it didn't answer in time",
      tone: "warn",
    });
    expect(Object.keys(lost).sort()).toEqual(["check", "lines", "title", "tone"]);
  });

  it("F-050: a partial clean-up lists what is left, says the gateway's machine is where it is handled, and is never worded as done", () => {
    const partial = resultView(
      "Pip",
      answered({
        removed: [{ path: "/srv/claw/workspaces/pip", method: "trash" }],
        failed: [{ path: "/srv/claw/agents/pip", reason: "Operation not permitted" }],
      }),
    )!;
    expect(partial.title).toBe("Pip was deleted, but some of it is left");
    expect(partial).toMatchObject({ tone: "danger", check: false });
    expect(partial.lines).toContainEqual({
      text: "Couldn't move to the Trash: /srv/claw/agents/pip. Operation not permitted",
      tone: "danger",
    });
    expect(partial.lines.at(-1)).toEqual({ text: LEFT_LINE, tone: "danger" });
    expect(LEFT_LINE).toBe("What is left has to be handled on the gateway's machine.");
    const purge = resultView("Pip", answered({ purgeFailed: true }))!;
    expect(purge.title).toBe("Pip was deleted, but some of it is left");
    expect(purge.lines.map((line) => line.text)).toContain(LEFT_LINE);
    // A list that couldn't be read after it can be read again; the answer stands.
    expect(resultView("Pip", answered({ purgeFailed: true, listed: null }))!).toMatchObject({
      title: "Pip was deleted, but some of it is left",
      check: true,
    });
  });

  it("F-050: a bot listed under the id with no name of its own is not given the deleted bot's", () => {
    const view = resultView("Pip", answered({ listed: true }))!;
    expect(view.lines[0]!.text).toBe("The gateway still lists a bot under the same id.");
    expect(view.lines[0]!.text).not.toMatch(/Pip/);
  });

  it("F-050: a task-record clean-up that failed is said without a claim about folders", () => {
    const view = resultView(
      "Pip",
      answered({
        purgeFailed: true,
        removed: [{ path: "/srv/claw/workspaces/pip", method: "trash" }],
      }),
    )!;
    const text = view.lines.map((line) => line.text);
    expect(text).toContain("The gateway couldn't clear its task records.");
    expect(text).toContain("Moved to the Trash: /srv/claw/workspaces/pip");
    expect(text.join(" ")).not.toMatch(/moved no folders/);
  });

  it("F-276: a moved path counted but not shown is a move in every line", () => {
    const view = resultView(
      "Pip",
      answered({ deleteFiles: true, removed: [], removedOmitted: 1 }),
    )!;
    const text = view.lines.map((line) => line.text);
    expect(text).toContain("The gateway moved one path to the Trash, not shown here.");
    expect(text.join(" ")).not.toMatch(/didn't report moving/);
    const kept = resultView(
      "Pip",
      answered({ deleteFiles: false, removed: [], removedOmitted: 1 }),
    )!;
    expect(kept.lines[0]!.text).toMatch(/but it moved one to the Trash/);
    expect(kept.lines.map((line) => line.text)).not.toContain(
      "Clawtrate asked the gateway to keep its folders.",
    );
    const gone = resultView(
      "Pip",
      answered({ deleteFiles: true, removed: [], missingOmitted: 2 }),
    )!;
    expect(gone.lines.map((line) => line.text)).toContain(
      "2 paths were already gone, not shown here.",
    );
    expect(gone.lines.map((line) => line.text).join(" ")).not.toMatch(/didn't report moving/);
  });

  it("F-050: closing a result lands on the Main Bot only on the gateway's answer, never on absence", () => {
    expect(deletedOnClose(answered())).toBe(true);
    expect(deletedOnClose(answered({ listed: null }))).toBe(false);
    for (const outcome of [
      { kind: "unconfirmed", message: "lost", deleteFiles: false, listed: false },
      { kind: "not-sent", message: "Not connected to the gateway." },
    ] as const)
      expect(deletedOnClose(outcome)).toBe(false);
  });

  it("F-050: a reply that establishes nothing reads as not confirmed, as a lost one does", () => {
    const view = resultView("Pip", {
      kind: "unconfirmed",
      message: "its answer didn't say this bot was deleted",
      deleteFiles: false,
      listed: true,
    })!;
    expect(view.title).toBe("The gateway didn't confirm the delete");
    expect(view.lines[0]!.text).toBe(
      "The gateway didn't confirm the delete: its answer didn't say this bot was deleted",
    );
    expect(resultView("Pip", { kind: "not-sent", message: "x" })).toBeNull();
  });

  it("F-050: any failure once the request left offers Check again, also when the list after it lacks the bot", () => {
    // A refusal in the gateway's words, as a timeout: neither establishes what was removed.
    const refused = resultView("Pip", {
      kind: "unconfirmed",
      message: "agent is busy",
      deleteFiles: false,
      listed: true,
    })!;
    expect(refused).toMatchObject({ title: "The gateway didn't confirm the delete", check: true });
    expect(refused.lines[0]!.text).toBe("The gateway didn't confirm the delete: agent is busy");
    const gone = resultView("Pip", {
      kind: "unconfirmed",
      message: "it didn't answer in time",
      deleteFiles: true,
      listed: false,
    })!;
    expect(gone).toMatchObject({ title: "Pip is no longer listed on this gateway", check: true });
  });

  it("F-050 F-464: nothing sent says why, over the fresh read", () => {
    expect(
      changedLine("Pip", {
        kind: "changed",
        reason: "shared",
        read: read({ folder: "shared", sharedWith: ["Quill"] }),
      }),
    ).toBe(
      "Also used by Quill, so Clawtrate won't ask to remove its workspace folder. Nothing was sent. Check what goes, then delete again.",
    );
    // A read that decided nothing has no line over facts, and no result: the dialog reads again.
    const unread = { kind: "unread", message: "x" } as const;
    expect(changedLine("Pip", unread)).toBeNull();
    expect(resultView("Pip", unread)).toBeNull();
    expect(changedLine("Juniper", { kind: "changed", reason: "main", read: read() })).toBe(
      "Juniper is your Main Bot, so it can't be deleted. Nothing was sent.",
    );
    expect(changedLine("Pip", { kind: "changed", reason: "moved", read: read() })).toBe(
      "Pip's workspace folder has changed on the gateway. Nothing was sent, and the folder box is cleared. Check what goes, then delete again.",
    );
    expect(changedLine("Pip", { kind: "changed", reason: "changed", read: read() })).toMatch(
      /has changed on the gateway since you looked\. Nothing was sent\./,
    );
    expect(changedLine("Pip", { kind: "changed", reason: "apps", read: read() })).toBe(
      "Pip's apps have changed since you looked. Nothing was deleted. Check what goes, then delete again.",
    );
    expect(changedLine("Pip", { kind: "changed", reason: "files", read: read() })).toMatch(
      /can't remove Pip's folder now\. Nothing was sent\./,
    );
    expect(resultView("Pip", { kind: "changed", reason: "gone", read: read() })).toBeNull();
  });
});

describe("Delete bot…: the newest read decides", () => {
  it("F-050: a read a later one superseded is dropped, its answer and its failure alike", () => {
    const begin = newestOnly();
    const first = begin();
    expect(first()).toBe(true);
    const second = begin();
    expect(first()).toBe(false);
    expect(second()).toBe(true);
  });
});

describe("Delete bot…: typing the name to confirm", () => {
  it("F-050: Delete waits for the bot's name, typed exactly: nothing, wrong or another case don't match", () => {
    const target = confirmTargetOf("Pip", "pip");
    expect(target).toEqual({ text: "Pip", by: "name" });
    expect(confirmLabel(target)).toBe("To confirm, type the bot's name: Pip");
    for (const typed of ["", "   ", "Pi", "pip", "PIP", "Pip!", "Pip Pip"])
      expect(confirmMatches(typed, target), typed).toBe(false);
    for (const typed of ["Pip", "  Pip", "Pip  "]) expect(confirmMatches(typed, target)).toBe(true);
  });

  it("F-050: a name that changes under the dialog is the one to type", () => {
    const before = confirmTargetOf("Pip", "pip");
    const after = confirmTargetOf("Quill", "pip");
    expect(confirmMatches("Pip", before)).toBe(true);
    expect(confirmMatches("Pip", after)).toBe(false);
    expect(confirmMatches("Quill", after)).toBe(true);
  });

  it("F-050: a bot with no name is confirmed by its id, and the label says so; one named as its id by that name", () => {
    const unnamed = confirmTargetOf(null, "pip");
    expect(unnamed).toEqual({ text: "pip", by: "unnamed" });
    expect(confirmLabel(unnamed)).toBe("This bot has no name. To confirm, type its id: pip");
    expect(confirmLabel(confirmTargetOf("pip", "pip"))).toBe(
      "To confirm, type the bot's name: pip",
    );
  });

  it("F-050: a name with a line break, or longer than the dialog shows, is confirmed by the id, and the label says why", () => {
    for (const name of ["Pip\nthe second", "P".repeat(257)]) {
      const target = confirmTargetOf(name, "pip");
      expect(target).toEqual({ text: "pip", by: "untypable" });
      expect(confirmLabel(target)).toBe(
        "This bot's name can't be typed here. To confirm, type its id: pip",
      );
    }
  });

  it("F-050: by the button, it says what won't come back, true to the folder choice, and leaves can't be undone to the lead", () => {
    expect(finalLine("Pip", false)).toBe("Pip and its tasks won't come back.");
    expect(finalLine("Pip", true)).toBe(
      "Pip and its tasks won't come back; folders the gateway removes go to the Trash on its machine.",
    );
    for (const on of [undefined, "this Mac"])
      for (const ticked of [false, true])
        expect(finalLine("Pip", ticked, on)).not.toMatch(/undone/);
  });
});

describe("#4726: a delete the app can undo", () => {
  const kept = read({ workspace: null, restorable: true });

  it("#4726: Undo is offered only on the engine, for a bot it can put back, with the folder kept", () => {
    expect(undoable(kept, false, "this Mac")).toBe(true);
    expect(undoable(kept, true, "this Mac")).toBe(false);
    expect(undoable(read(), false, "this Mac")).toBe(false);
    expect(undoable(kept, false)).toBe(false);
  });

  it("#9152: on an engine that lists deleted bots, the dialog says the bot can still be put back", () => {
    expect(putBackLaterLine("Pip")).toBe("After that, you can still put Pip back in Settings.");
  });

  it("#4726: with Undo, the dialog says how long, and what doesn't come back; without it, that it can't be undone", () => {
    expect(undoLine("Pip", true)).toBe("You can undo this for a few seconds after you delete Pip.");
    expect(undoLine("Pip", false)).toBe("Deleting Pip can't be undone.");
    expect(finalUndoLine("Pip")).toBe(
      "Once Undo is gone, the app can't bring Pip and its tasks back.",
    );
    expect(deleteLines("Pip", kept, false, "this Mac", true)).toEqual({
      goes: [
        "Pip, with its settings and its place in your sidebar",
        "Any access to your accounts, any Slack or Discord link, and work queued or in progress; Undo doesn't bring these back",
      ],
      stays: [
        "Its tasks, with the files sent in them, and its routines",
        "Its folder, with its job, instructions, memory, skills and files",
        "What Pip said in other bots' tasks",
      ],
    });
  });

  it("#2531: a bot whose move here hasn't ended is first said to be maybe the only full copy; every other keeps its words", () => {
    expect(undoLine("Otto", false, true)).toBe(
      "This may be the only full copy of Otto. Deleting it can't be undone.",
    );
    expect(undoLine("Otto", true, true)).toBe(
      "This may be the only full copy of Otto. You can undo this for a few seconds after you delete Otto.",
    );
    expect(undoLine("Otto", false, undefined)).toBe("Deleting Otto can't be undone.");
  });

  it("#4726: what Undo doesn't bring back names only what the bot has, or says that isn't known, and its work always", () => {
    const line = (accounts: boolean | null, links: boolean | null) =>
      deleteLines("Pip", { ...kept, ends: { accounts, links } }, false, "this Mac", true).goes[1];
    expect(line(true, true)).toBe(
      "Its access to your accounts, its Slack or Discord link, and work queued or in progress; Undo doesn't bring these back",
    );
    expect(line(true, false)).toBe(
      "Its access to your accounts, and work queued or in progress; Undo doesn't bring these back",
    );
    expect(line(false, true)).toBe(
      "Its Slack or Discord link, and work queued or in progress; Undo doesn't bring these back",
    );
    expect(line(null, true)).toBe(
      "Any access to your accounts, its Slack or Discord link, and work queued or in progress; Undo doesn't bring these back",
    );
    expect(line(null, false)).toBe(
      "Any access to your accounts, and work queued or in progress; Undo doesn't bring these back",
    );
    expect(line(false, false)).toBe("Work queued or in progress; Undo doesn't bring it back");
  });
});

describe("#1648: a delete whose cleanup the gateway couldn't finish", () => {
  const unfinished = (
    over: Partial<Extract<BotDeleteOutcome, { kind: "unfinished" }>> = {},
  ): BotDeleteOutcome => ({
    kind: "unfinished",
    deleteFiles: false,
    again: false,
    conversations: true,
    failed: [],
    failedOmitted: 0,
    detail:
      'Agent "pip" was removed from configuration, but deletion cleanup is still pending: session-store cleanup failed; ~/.openclaw/agents/pip/agent/sessions.sqlite: purge session entries.',
    listed: false,
    ...over,
  });

  it("the outcome first: deleted; then what is left; then Finish removing, once; the gateway's words only behind the i", () => {
    expect(resultView("Pip", unfinished())).toEqual({
      title: "Pip was deleted",
      tone: "warn",
      lines: [
        { text: "The gateway couldn't finish removing Pip's stored conversations.", tone: "warn" },
        { text: "Finish removing asks the gateway to try once more." },
      ],
      check: false,
      finish: true,
      detail: unfinished().kind === "unfinished" ? (unfinished() as { detail: string }).detail : "",
    });
    // Closing lands on the Main Bot, as after any delete the gateway answered.
    expect(deletedOnClose(unfinished())).toBe(true);
  });

  it("refused the same way after Finish removing: OpenClaw has to restart, and no button that can't help", () => {
    const view = resultView("Pip", unfinished({ again: true }))!;
    expect(view.finish).toBe(false);
    expect(view.lines.at(-1)).toEqual({
      text: "OpenClaw has to restart to finish removing Pip. Restart OpenClaw on the gateway's machine; it finishes removing Pip as it starts.",
      tone: "warn",
    });
  });

  it("a folder it couldn't move is said with its path; a bot listed again under the id is never offered Finish removing", () => {
    const folder = resultView(
      "Pip",
      unfinished({
        conversations: false,
        failed: [{ path: "~/claw/pip", reason: "Trash unavailable" }],
      }),
    )!;
    expect(folder.lines[0]).toEqual({
      text: "Couldn't move to the Trash: ~/claw/pip. Trash unavailable",
      tone: "warn",
    });
    expect(resultView("Pip", unfinished({ listed: true }))!.finish).toBe(false);
  });

  it("Finish removing ended it", () => {
    expect(resultView("Pip", { kind: "finished", nothingLeft: false })).toEqual({
      title: "Pip was deleted",
      tone: null,
      lines: [{ text: "The gateway removed what was left of Pip." }],
      check: false,
    });
    expect(resultView("Pip", { kind: "finished", nothingLeft: true })!.lines).toEqual([
      { text: "Nothing of Pip was left on the gateway to remove." },
    ]);
  });
});

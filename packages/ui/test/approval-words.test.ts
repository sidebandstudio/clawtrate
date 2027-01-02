import { initialState, type ApprovalCard, type Bot, type QuestionCard } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { approvalCard } from "../../engine-client/src/fold/cards.ts";
import type { AgentRequest } from "../../engine/src/wire/frames.ts";
import { ApprovalCardView } from "../src/cards/ApprovalCard.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import {
  approvalLine,
  approvalView,
  questionNote,
  resolvedView,
  sendableDecisions,
} from "../src/cards/model.ts";

const card = (prompt: string, action?: ApprovalCard["action"]) =>
  ({
    kind: "plugin",
    status: "pending",
    agentId: null,
    relation: null,
    plugin: { title: prompt, description: null, detail: null, pluginId: null, toolName: null },
    systemAgent: null,
    exec: null,
    allowedDecisions: ["allow-once", "deny"],
    ...(action === undefined ? {} : { action }),
  }) as unknown as ApprovalCard;
const ada = { id: "ada", name: "Ada" } as Bot;

describe("F-721: the desktop's approval card on the engine", () => {
  it("leads with what the bot wants to do, the call under it in code", () => {
    const command = "rm -rf ~/Downloads/old-receipts";
    const view = approvalView(card(command, { kind: "command", command }), [], ada, "this Mac");
    expect(view.title).toBe("Delete old-receipts, and everything inside if it's a folder?");
    expect(view.summary).toMatchObject({ lead: "", code: command, codeFull: null });
    expect(view.exact).toEqual({ label: "Command", text: command });

    const files = approvalView(
      card("Change files", { kind: "file_change", paths: ["/work/a.md", "/work/b.md"] }),
      [],
      ada,
      "this Mac",
    );
    expect(files.title).toBe("Ada wants to change 2 files");
    expect(files.summary).toMatchObject({
      code: "/work/a.md…",
      codeFull: "/work/a.md\n/work/b.md",
    });
    expect(files.exact).toEqual({ label: "Files", text: "/work/a.md\n/work/b.md" });
  });

  it("#5080: a waiting command is shown whole, its line breaks kept and what hides written out", () => {
    const command = "sort beds.csv\nuniq \u202Eall";
    const view = approvalView(card(command, { kind: "command", command }), [], ada, "this Mac");
    expect(view.asked?.text).toBe("sort beds.csv\nuniq [U+202E]all");
    expect(view.exact).toEqual({ label: "Command", text: "sort beds.csv\nuniq [U+202E]all" });
  });

  it("keeps the reason the agent gave, and no line without one", () => {
    const command = "curl -O https://example.com/receipts.zip";
    const reason = "Needs network access to fetch the receipts.";
    const asked = card(`${reason}\n${command}`, { kind: "command", command, reason });
    expect(approvalView(asked, [], ada, "this Mac")).toMatchObject({
      title: "Ada wants to run a command",
      summary: { code: command },
      reason,
    });
    // Details has all of it, as the card shows no more than its first lines.
    expect(approvalView(asked, [], ada, "this Mac").rows).toContainEqual({
      label: "Reason",
      value: reason,
    });
    const without = approvalView(card(command, { kind: "command", command }), [], ada);
    expect(without.reason).toBeNull();
    expect(without.rows.map(({ label }) => label)).not.toContain("Reason");
  });

  it("#5255: a command's card gives the bot's reason first, then the command, before its buttons", () => {
    const drawn = (action: NonNullable<AgentRequest["action"]>) => {
      const connection = {
        ...initialState.connection,
        ...{ status: "connected", engine: true, canApprove: true },
      };
      const env = {
        ...{ taskKey: "task-a", bot: ada, bots: [], connection, connected: true },
        runOf: () => undefined,
      } as unknown as CardEnv;
      const request = {
        ...{ id: "r1", turnId: "u1", taskId: "task-a", kind: "approval", prompt: "Asks", action },
        options: [
          { id: "allow_once", label: "Allow" },
          { id: "decline", label: "Decline" },
        ],
        ...{ status: "open", answer: null, createdAt: 1 },
      } as unknown as AgentRequest;
      const shown = approvalCard(request, "ada");
      const html = renderToStaticMarkup(
        createElement(
          CardEnvContext.Provider,
          { value: env },
          createElement(ApprovalCardView, { card: shown, domId: "card" }),
        ),
      );
      return [...html.matchAll(/request-(title|reason|asked|actions)"/gu)].map(([, part]) => part);
    };
    const reason = "To see how full the disks are.";
    const command = { kind: "command", command: "df -h /srv" } as const;
    const parts = drawn({ ...command, reason });
    expect(parts.slice(0, 4)).toEqual(["title", "reason", "asked", "actions"]);
    expect(parts.filter((part) => part === "reason")).toHaveLength(1);
    expect(drawn(command).slice(0, 3)).toEqual(["title", "asked", "actions"]);
    // Any other card keeps its reason under its call.
    const page = { kind: "tool", tool: "WebFetch: https://example.com/beds", reason } as const;
    expect(drawn(page).filter((part) => part === "reason")).toHaveLength(1);
  });

  it("#4187: says what allowing it ends only where the engine does", () => {
    const ends = (action: ApprovalCard["action"]) =>
      approvalView(card("ls", action), [], ada, "this Mac").ends;
    const command = { kind: "command", command: "ls" } as const;
    expect(ends({ ...command, closesAccounts: true })).toBe(
      "If you allow this, Ada can't use your accounts in this chat any more.",
    );
    expect(ends(command)).toBeNull();
    expect(ends(undefined)).toBeNull();
  });

  it("#4187: says that the chat can't use the accounts once they were closed under the card", () => {
    const line = "This chat can't use your accounts any more.";
    const closed = (action: ApprovalCard["action"]) => ({
      ...card("ls", action),
      accountsClosed: true as const,
    });
    const command = { kind: "command", command: "ls" } as const;
    // Also where an engine left the sentence it replaces.
    for (const action of [command, { ...command, closesAccounts: true } as const, undefined])
      expect(approvalView(closed(action), [], ada, "this Mac").ends).toBe(line);
  });

  it("#4187: says the same on the card that asked for an account, closed with the accounts", () => {
    const note = (raw: unknown, state: "running" | "completed") =>
      questionNote({ status: "closed", raw } as QuestionCard, { state });
    for (const state of ["running", "completed"] as const)
      expect(note({ kind: "approval", accountsClosed: true }, state)).toBe(
        "This chat can't use your accounts any more.",
      );
    expect(note({ kind: "approval" }, "completed")).toBe("Closed: the run ended");
  });

  it("reads a request without an action as before", () => {
    const view = approvalView(card("rm -rf ~/Downloads/old-receipts"), [], ada, "this Mac");
    expect(view.title).toBe("Ada asks for approval");
    expect(view.summary).toMatchObject({ lead: "rm -rf ~/Downloads/old-receipts", code: null });
  });

  it("#9590: once a change of files is over, its line names the file as its card did, the whole path in Details", () => {
    const over = (paths: string[], change: Partial<ApprovalCard>) => {
      const settled = { ...card("Tidy the plan", { kind: "file_change", paths }), ...change };
      const view = approvalView(settled, [], ada, "this Mac");
      return { line: approvalLine(settled, view), exact: view.exact?.text };
    };
    const note = "/srv/a folder with a long name/engine/bots/ada/note.txt";
    for (const status of ["denied", "allowed", "expired", "cancelled", "closed"] as const)
      expect(over([note], { status }), status).toEqual({ line: "Change note.txt", exact: note });
    const two = ["/work/a.md", "/work/b.md"];
    expect(over(two, { status: "denied" })).toEqual({
      line: "Change 2 files",
      exact: two.join("\n"),
    });
    // One that names no file keeps the request's own words.
    expect(over([], { status: "denied" }).line).toBe("Tidy the plan");
  });
});

describe("#4168: an engine tool's card opens on its whole text", () => {
  const plugin = (detail: string, detailCut?: true) => {
    const asked = card("Message Bo: Water the beds…");
    return { ...asked, plugin: { ...asked.plugin!, detail, ...(detailCut && { detailCut }) } };
  };

  it("#4168: shows the text exactly as it will be sent, with no note when nothing is hidden", () => {
    const whole = "Water the beds.\n\tThen the pots, 👩‍🌾 and all.";
    const view = approvalView(plugin(whole), [], ada, "this Mac");
    expect(view.exact).toEqual({ label: "Detail", text: whole });
    expect(view.rows.map((row) => row.label)).not.toContain("Hidden");
    expect(view.rows.map((row) => row.label)).not.toContain("Cut");
  });

  it("#4168: writes each character that would not show as its code, and says so", () => {
    const view = approvalView(plugin("Pay \u202Eevil\u202C now\u200B."), [], ada, "this Mac");
    expect(view.exact).toEqual({ label: "Detail", text: "Pay [U+202E]evil[U+202C] now[U+200B]." });
    expect(view.rows).toContainEqual({
      label: "Hidden",
      value:
        "This has characters that don't show, or that change the order of the text. Each is written here as its code, such as [U+202E]. They're sent as they are.",
    });
  });

  it("#4168: says when the engine kept only the first part of the text", () => {
    const view = approvalView(plugin("x".repeat(20_000), true), [], ada, "this Mac");
    expect(view.rows).toContainEqual({
      label: "Cut",
      value: "Only its first 20,000 characters are shown.",
    });
  });
});

describe("#6585: a request to delete a folder", () => {
  const command = 'cd /srv/bots && rm -r "/srv/bots/old_seeds" && echo done';
  const reason = "Clear away one old list";
  const asked = (change: Partial<ApprovalCard> = {}, text = command) => {
    const action = { kind: "command", command: text, reason, botReason: true } as const;
    return { ...card(text, action), ...change };
  };
  const view = (each: ApprovalCard) => approvalView(each, [], ada, "this Mac");

  it("#6585: names the folder from the command, and what the bot says of it as the bot's", () => {
    expect(view(asked())).toMatchObject({
      title: "Delete old_seeds, and everything inside if it's a folder?",
      reason,
      reasonLabel: "Ada's explanation",
      asked: { text: command },
      exact: { label: "Command", text: command },
      once: true,
    });
    expect(view(asked()).rows).toContainEqual({ label: "Ada's explanation", value: reason });
    expect(view(asked({}, "rm -r *.log")).title).toBe("This deletes files. Check the command.");
    // Whose words they are isn't known of an older engine's request.
    expect(view(card(command, { kind: "command", command, reason })).reasonLabel).toBeNull();
  });

  it("#6585: once it is over, its line names the same deletion beside how it was answered", () => {
    const line = (each: ApprovalCard) => approvalLine(each, view(each));
    const denied = asked({ status: "denied", declineLabel: "Don't allow" });
    expect(line(denied)).toBe("Delete old_seeds, and everything inside if it's a folder");
    expect(resolvedView(denied, [], ada, undefined, "this Mac")).toMatchObject({
      tag: "Not allowed",
      sentence: "Not allowed. Nothing was done.",
    });
    expect(view(denied).exact?.text).toBe(command);
    expect(line(asked({ status: "denied" }, "cd /srv && rm -r *.log"))).toBe(
      "Delete files: rm -r *.log",
    );
    // A command that isn't known to change or only read files starts at what it does.
    expect(line(asked({ status: "allowed" }, "cd /srv/bots && df -h"))).toBe("df -h");
  });
});

describe("#6585: a request to only read a file", () => {
  const folder = "/srv/bots/ada";
  const command = `cd "${folder}" && unzip -p "${folder}/Orders.xlsx" xl/worksheets/sheet1.xml`;
  const reason = "Read the sheet in Orders.xlsx";
  const said = { reason, botReason: true } as const;
  const asked = (more: object, status: ApprovalCard["status"] = "pending", text = command) => ({
    ...card(text, { kind: "command", command: text, ...more }),
    status,
  });
  const view = (each: ApprovalCard) => approvalView(each, [], ada, "this Mac");
  const line = (each: ApprovalCard) => approvalLine(each, view(each));

  it("#6585: is called what the bot says of it once, over the whole command", () => {
    const waits = view(asked({ ...said, folder }));
    expect(waits).toMatchObject({ title: reason, reason: null, asked: { text: command } });
    expect(waits.exact?.text).toBe(command);
    expect(waits.rows).toContainEqual({ label: "Ada's explanation", value: reason });
    expect(line(asked({ ...said, folder }, "denied"))).toBe(reason);
  });

  it("#6585: with no words from the bot, names the program and the file", () => {
    expect(view(asked({ folder })).title).toBe("Run unzip Orders.xlsx?");
    expect(line(asked({ folder }, "allowed"))).toBe("unzip Orders.xlsx");
    // Kept by an older engine, which didn't say what the bot's folder is.
    const older = asked({ reason }, "denied");
    expect(line(older)).toBe(`unzip ${folder}/Orders.xlsx`);
    expect(view(older).exact?.text).toBe(command);
  });

  it("#6585: names a change or another folder's file over the bot's words, which stay its own", () => {
    for (const [text, title] of [
      [`${command} && rm Orders.xlsx`, "Delete Orders.xlsx, and run more commands?"],
      ["cat /etc/hosts", "Run cat /etc/hosts?"],
    ] as const)
      expect(view(asked({ ...said, folder }, "pending", text))).toMatchObject({
        ...{ title, reason, reasonLabel: "Ada's explanation" },
      });
  });

  it("#6653: a read outside the bot's folder is named while it waits and once it is over, over the whole command", () => {
    const notes = { ...said, reason: "Read the notes" };
    for (const [text, from, says] of [
      [String.raw`cat "D:\Public\example.txt"`, ".", String.raw`cat “D:\Public\example.txt”`],
      [
        "cd /work/other && ls && cat /work/fern/notes.md",
        "/work/fern",
        "ls /work/other and 1 more",
      ],
    ] as const) {
      const waits = view(asked({ ...notes, folder: from }, "pending", text));
      expect(waits).toMatchObject({
        ...{ title: `Run ${says}?`, reason: notes.reason, reasonLabel: "Ada's explanation" },
      });
      expect(waits.exact?.text).toBe(text);
      for (const status of ["allowed", "denied"] as const) {
        const over = asked({ ...notes, folder: from }, status, text);
        expect(line(over)).toBe(says);
        expect(view(over).exact?.text).toBe(text);
      }
    }
  });
});

describe("#4918: a command that waits for an answer stands on the card", () => {
  const view = (command: string, change: Partial<ApprovalCard> = {}, reason?: string) =>
    approvalView(
      { ...card(command, { kind: "command", command, ...(reason && { reason }) }), ...change },
      [],
      ada,
      "this Mac",
    );
  const face = (command: string) => view(command).asked?.text;

  it("#4918: a short one is whole, over the bot's description, and with none it stands alone", () => {
    expect(view("df -h", {}, "Looks at the disks.")).toMatchObject({
      asked: { text: "df -h", address: false, command: true },
      reason: "Looks at the disks.",
      exact: { label: "Command", text: "df -h" },
    });
    expect(view("df -h")).toMatchObject({ asked: { text: "df -h" }, reason: null });
  });

  it("#4918: a long one is a bounded piece from its beginning, marked where it is cut, and whole in Details", () => {
    const long = `sort -u ${"beds.csv ".repeat(5000)}end`;
    const shown = face(long)!;
    expect(shown.length).toBeLessThanOrEqual(480);
    expect(shown.endsWith("…")).toBe(true);
    expect(long.startsWith(shown.slice(0, -1))).toBe(true);
    expect(view(long).exact?.text).toBe(long);
  });

  it("#4918: one of many lines keeps its first three as they are, marked at the break", () => {
    expect(face("cd beds\n  sort a\n\nwc a")).toBe("cd beds\n  sort a\n…");
    expect(face("cd beds\r\nsort a\r\nwc a\r\n")).toBe("cd beds\nsort a\nwc a");
  });

  it("#4918: blank lines before it don't push it out of sight", () => {
    const command = "\n  \n\n\nrm beds.csv";
    expect(face(command)).toBe("rm beds.csv");
    expect(view(command).exact?.text).toBe(command);
  });

  it("#4918: a character that doesn't show is its code on the card and in Details", () => {
    const seen = view("rm \u202Ebeds.csv\u200B");
    expect(seen.asked?.text).toBe("rm [U+202E]beds.csv[U+200B]");
    expect(seen.exact?.text).toBe("rm [U+202E]beds.csv[U+200B]");
  });

  it("#4918: a credential hidden in Details is hidden the same way on the card", () => {
    const seen = view("curl -H 'Key: [hidden]' https://example.com");
    expect(seen.asked?.text).toBe(seen.exact?.text);
    expect(seen.asked?.text).toContain("[hidden]");
  });

  it("#4918: an answered one reads as it did", () => {
    for (const status of ["allowed", "denied", "closed"] as const) {
      const seen = view("rm \u202Ebeds.csv", { status });
      expect(seen.asked).toBeNull();
      expect(seen.exact?.text).toBe("rm \u202Ebeds.csv");
    }
  });

  it("#4918: a file change, more access, and a command that is the card's own words have no box", () => {
    const asked = (action?: ApprovalCard["action"]) =>
      approvalView(card("rm beds.csv", action), [], ada, "this Mac").asked;
    expect(asked({ kind: "file_change", paths: ["/work/a.md"] })).toBeNull();
    expect(asked({ kind: "access" })).toBeNull();
    expect(asked({ kind: "command" })).toBeNull();
    expect(asked()).toBeNull();
  });
});

describe("#5833: a request to read one file or search one folder", () => {
  const june = { name: "june.pdf", folder: "~/Documents" };
  const read = "Read: /srv/sam/Documents/june.pdf";
  const view = (prompt: string, action: ApprovalCard["action"], more: Partial<ApprovalCard> = {}) =>
    approvalView({ ...card(prompt, action), ...more }, [], ada, "this Mac");

  it("#5718: the desktop names the file or folder and never cuts the grant or offers it to a non-manager", () => {
    const path = "/work/" + "deep/".repeat(40) + "May";
    const base = {
      kind: "tool",
      tool: "Read",
      place: { name: "notes.txt", folder: path },
    } as const;
    for (const [readScope, button] of [
      [{ kind: "read_folder", path }, "Always allow in “May”"],
      [{ kind: "read_file", path: path + "/notes.txt" }, "Always allow reading notes.txt"],
    ] as const) {
      const action = { ...base, readScope };
      expect(view(read, action)).toMatchObject({
        always: true,
        alwaysAny: button,
        asked: { text: readScope.path },
      });
      const can = (canManage: boolean) =>
        sendableDecisions(card(read, action), false, { engine: true, canManage }, readScope);
      // The phone gives no displayed scope.
      expect(
        sendableDecisions(card(read, action), false, { engine: true, canManage: true }).has(
          "allow-always",
        ),
      ).toBe(false);
      expect(can(true).has("allow-always")).toBe(true);
      expect(can(false).has("allow-always")).toBe(false);
    }
    expect(view(read, { ...base, readScope: "once" }).always).toBe(false);
    expect(view(read, { ...base, exact: true }).always).toBe(false);
  });

  it("#5833: the title names the file, its folder is under it, and Details stays as it was", () => {
    const before = view(read, { kind: "tool", tool: "Read", exact: true });
    expect(before).toMatchObject({ title: "Ada wants to use Read", asked: null, alwaysAny: null });
    const place = { ...june, asGiven: true } as const;
    const now = view(read, { kind: "tool", tool: "Read", exact: true, place });
    expect(now).toMatchObject({
      title: "Ada wants to read june.pdf",
      asked: { text: "~/Documents", address: false },
      alwaysAny: "Always allow any file",
      exact: { label: "Request", text: read },
    });
    expect(now.rows).toEqual(before.rows);
  });

  it("#5833: Details has the place whole where the call's words don't, behind a link or for a search", () => {
    const action = { kind: "tool", tool: "Read", place: june } as const;
    // Also where the path of the link ends as the file's own does.
    for (const link of ["/work/ada/notes.md", "/work/ada/Documents/june.pdf"])
      expect(view(`Read: ${link}`, action).rows, link).toContainEqual({
        ...{ label: "File", value: "~/Documents/june.pdf", mono: true },
      });
    const place = { name: "Invoices", folder: "~/Documents", search: true } as const;
    const search = view("Grep", { kind: "tool", tool: "Grep", place });
    expect(search).toMatchObject({
      title: "Ada wants to search in Invoices",
      asked: { text: "~/Documents" },
      alwaysAny: "Always allow any folder",
    });
    expect(search.rows).toContainEqual({
      ...{ label: "Searches in", value: "~/Documents/Invoices", mono: true },
    });
  });

  it("#5833: once answered its line is as it was, with nothing under it", () => {
    const action = { kind: "tool", tool: "Read", place: june } as const;
    const over = view(read, action, { status: "allowed" });
    expect(over.asked).toBeNull();
    expect(approvalLine({ ...card(read, action), status: "allowed" }, over)).toBe(read);
  });

  it("#5833: the title of a web page's card still says that always means any site", () => {
    const page = view("WebFetch: https://example.com/a", { kind: "tool", tool: "WebFetch" });
    expect(page.alwaysAny).toBe("Always allow any site");
    expect(view("WebSearch: beans", { kind: "tool", tool: "WebSearch" }).alwaysAny).toBeNull();
  });
});

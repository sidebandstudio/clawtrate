// A bot that takes a name in the chat (F-552): the name it writes on its IDENTITY.md's
// `- Name:` line is applied at once by one device, kept in the record of changes on the gateway
// (`users.prefs`), and shown with Undo. The answers are as a development gateway gave them on
// OpenClaw 2026.10.6 and 2026.11.10: `agents.files.get` needs read, `agents.update` admin and
// stores a name with its runs of space collapsed, and `users.prefs.set` is a compare-and-set of
// one value of at most 4,096 bytes that any of the person's paired devices can replace.

import { describe, expect, it } from "vitest";
import {
  canUndoName,
  identityName,
  judgeRename,
  MAX_BOT_NAME_CHARS,
  nameWritten,
  namesInText,
  plainName,
  runTag,
  UNDO_WINDOW_MS,
  type RunFacts,
  type RunStepFacts,
} from "../src/bot-names.ts";
import type { Bot, NameRecordChange } from "../src/types.ts";

const NOW = 1_795_000_000_000;
const FILE_TAG = runTag("- **Name:** Juniper\n");
const bot = (id: string, name: string): Bot => ({
  id,
  name,
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
});
const READ_OWN: RunStepFacts = { toolName: "read", args: '{"path":"IDENTITY.md"}', ok: true };
const EDIT_OWN: RunStepFacts = {
  toolName: "edit",
  args: JSON.stringify({
    path: "IDENTITY.md",
    edits: [{ oldText: "- **Name:** Pip", newText: "- **Name:** Juniper" }],
  }),
  ok: true,
};
const step = (toolName: string, args = "{}"): RunStepFacts => ({ toolName, args, ok: true });
const change = (patch: Partial<NameRecordChange> = {}): NameRecordChange => ({
  bot: "pip",
  field: "name",
  from: "Pip",
  to: "Juniper",
  at: NOW - 1_000,
  run: runTag("run-1"),
  whose: "person",
  source: null,
  file: FILE_TAG,
  ...patch,
});

describe("F-552: whose ask a rename was", () => {
  const facts: RunFacts = {
    sentHere: true,
    text: "call yourself Juniper",
    attachments: false,
    steered: false,
    steps: [EDIT_OWN],
  };
  const judge = (patch: Partial<RunFacts>, name = "Juniper") =>
    judgeRename({ ...facts, ...patch }, name);

  it("F-552: the person's own ask only when every condition holds, each failing in turn", () => {
    expect(judge({})).toEqual({ whose: "person", source: null });
    expect(judge({ sentHere: false })).toEqual({ whose: "bot", source: null });
    expect(judge({ attachments: true })).toEqual({ whose: "bot", source: "attachment" });
    expect(judge({ steered: true })).toEqual({ whose: "bot", source: null });
    expect(judge({ text: "you choose a name" }).whose).toBe("bot");
    expect(judge({ steps: [step("web_fetch"), EDIT_OWN] })).toEqual({
      whose: "bot",
      source: "web",
    });
  });

  it("F-552: the name must be in the person's message as whole words, compared as names are", () => {
    expect(judge({ text: "call yourself   JUNIPER!" }).whose).toBe("person");
    expect(judge({ text: "call yourself Junipers" }).whose).toBe("bot");
    expect(judge({ text: "the junipersaurus" }).whose).toBe("bot");
    expect(namesInText("is Pippa there", "Pip")).toBe(false);
    expect(namesInText("Pip, then Pippa", "Pip")).toBe(true);
    expect(namesInText("name it Café Noir.", "café   noir")).toBe(true);
    // A hyphen joins words; a name with one is matched whole.
    expect(namesInText("my juniper-berry", "Juniper")).toBe(false);
    expect(namesInText("call yourself Juniper-Rose", "Juniper-Rose")).toBe(true);
    expect(namesInText("call yourself Juniper!", "Juniper")).toBe(true);
    // A message cut where the device stopped keeping it: its end is no word's end.
    expect(namesInText("call yourself Juniper", "Juniper", true)).toBe(false);
    expect(namesInText("call yourself Juniper! and", "Juniper", true)).toBe(true);
    expect(judge({ text: "call yourself Juniper", cut: true }).whose).toBe("bot");
  });

  it("F-552: reading the bot's own IDENTITY.md counts as reading a file, before the edit too", () => {
    expect(judge({ steps: [READ_OWN, EDIT_OWN] })).toEqual({ whose: "bot", source: "file" });
  });

  it("F-552: with no successful write of the bot's own file seen, the name is the file's, never the bot renaming itself", () => {
    for (const steps of [
      null,
      [],
      [READ_OWN],
      [{ ...EDIT_OWN, ok: false }],
      [step("edit", '{"path":"notes/IDENTITY.md"}')],
      [step("edit", '{"path":"notes.md","edits":[{"newText":"IDENTITY.md"}]}')],
    ])
      expect(judge({ steps }), JSON.stringify(steps)).toEqual({ whose: "file", source: null });
  });

  it("F-552: what counts as outside content before the last write, and what doesn't", () => {
    const before = (first: RunStepFacts) => judge({ steps: [first, EDIT_OWN] });
    expect(before(step("browser_navigate")).source).toBe("web");
    expect(before(step("read", '{"path":"notes/page.md"}')).source).toBe("file");
    expect(before(step("edit", '{"path":"notes.md"}')).source).toBe("file");
    expect(before(step("sessions_history")).source).toBe("conversation");
    expect(before(step("sessions_send")).source).toBe("conversation");
    expect(before(step("subagents")).source).toBe("conversation");
    expect(before(step("exec")).source).toBe("tool");
    expect(before(step("some_new_tool")).source).toBe("tool");
    for (const quiet of ["ask_user", "progress_card", "sessions_spawn"])
      expect(before(step(quiet)).whose, quiet).toBe("person");
    // F-628: Clawtrate's own reads hold text a bot may have written: they are outside content too.
    for (const read of ["clawtrate_bots", "clawtrate_tasks", "clawtrate_here"])
      expect(before(step(read)), read).toEqual({ whose: "bot", source: "tool" });
    // A reasoning step has no tool.
    expect(before({ toolName: null, args: null, ok: true }).whose).toBe("person");
    // The last write is the one judged: an earlier edit of the file, then a web read, then the edit.
    expect(judge({ steps: [EDIT_OWN, step("web_fetch"), EDIT_OWN] }).whose).toBe("bot");
    // A step after the last write isn't before it.
    expect(judge({ steps: [EDIT_OWN, step("web_search")] }).whose).toBe("person");
    const patch = step(
      "apply_patch",
      JSON.stringify({ input: "*** Begin Patch\n*** Update File: IDENTITY.md\n" }),
    );
    expect(judge({ steps: [patch] }).whose).toBe("person");
  });
});

describe("F-552: the record of changes", () => {
  it("F-552: Undo is offered only for the latest change of a bot still called what it made it, not undone, within seven days, putting back no other bot's name", () => {
    const bots = [bot("pip", "Juniper"), bot("otto", "Otto")];
    expect(canUndoName(change(), [change()], bots, NOW)).toBe(true);
    expect(canUndoName(change(), [change()], [bot("pip", "Maple")], NOW)).toBe(false);
    expect(canUndoName(change({ undone: NOW }), [change()], bots, NOW)).toBe(false);
    const later = change({ run: runTag("run-2"), from: "Juniper", to: "Juniper" });
    expect(canUndoName(change(), [change(), later], bots, NOW)).toBe(false);
    expect(canUndoName(change(), [change()], bots, NOW + UNDO_WINDOW_MS + 1)).toBe(false);
    // A forged name before that another bot has, compared as names are.
    const otto = change({ from: "OTTO" });
    expect(canUndoName(otto, [otto], bots, NOW)).toBe(false);
  });
});

describe("F-552: a bot that takes a name is renamed, with Undo", () => {
  it("F-552: names are read as the gateway reads them, and made plain and bounded as a rename saves them", () => {
    expect(identityName("- **Name:** Johnny\n- Name: (pick something you like)\n")).toBe("Johnny");
    const rlo = String.fromCharCode(0x202e);
    expect(plainName(`  <b>Jo</b>${String.fromCharCode(0)}\n${rlo}X  `)).toBe("<b>Jo</b> X");
    expect(Array.from(plainName("y".repeat(10_000))!)).toHaveLength(MAX_BOT_NAME_CHARS);
  });

  it("F-552: what a write puts on the Name line, by tool", () => {
    const own = (toolName: string, args: unknown, ok = true): RunStepFacts => ({
      toolName,
      args: JSON.stringify(args),
      ok,
    });
    const named = "- **Name:** Juniper\n";
    expect(nameWritten([own("write", { path: "IDENTITY.md", content: named })], "Juniper")).toBe(
      true,
    );
    expect(
      nameWritten(
        [own("edit", { path: "IDENTITY.md", oldText: "- Name: Pip", newText: "- Name: Juniper" })],
        "Juniper",
      ),
    ).toBe(true);
    const patch =
      "*** Begin Patch\n*** Update File: IDENTITY.md\n-- Name: Pip\n+- Name: Juniper\n*** End Patch";
    expect(nameWritten([own("apply_patch", { input: patch })], "Juniper")).toBe(true);
    // Not this name, another file, a failed write, an unreadable argument, a read.
    expect(nameWritten([own("write", { path: "IDENTITY.md", content: named })], "Maple")).toBe(
      false,
    );
    expect(nameWritten([own("write", { path: "notes/x.md", content: named })], "Juniper")).toBe(
      false,
    );
    expect(
      nameWritten([own("write", { path: "IDENTITY.md", content: named }, false)], "Juniper"),
    ).toBe(false);
    expect(
      nameWritten(
        [{ toolName: "write", args: '{"path":"IDENTITY.md","cont', ok: true }],
        "Juniper",
      ),
    ).toBe(false);
    expect(nameWritten([own("read", { path: "IDENTITY.md" })], "Juniper")).toBe(false);
    // A value-only edit doesn't show it changed the Name line.
    expect(
      nameWritten(
        [own("edit", { path: "IDENTITY.md", oldText: "Pip", newText: "Juniper" })],
        "Juniper",
      ),
    ).toBe(false);
    expect(nameWritten([own("edit", { path: "IDENTITY.md", newText: named })], "Juniper")).toBe(
      false,
    );
    // An edit of another line whose text before already named it: someone else wrote that name.
    const spans = {
      oldText: "- Name: Juniper\n- Creature: owl",
      newText: "- Name: Juniper\n- Creature: fox",
    };
    expect(nameWritten([own("edit", { path: "IDENTITY.md", ...spans })], "Juniper")).toBe(false);
    expect(
      nameWritten(
        [
          own("edit", {
            path: "IDENTITY.md",
            edits: [{ oldText: "- Creature: owl", newText: "x" }, spans],
          }),
        ],
        "Juniper",
      ),
    ).toBe(false);
    expect(
      nameWritten(
        [
          own("edit", {
            path: "IDENTITY.md",
            edits: [spans, { old_string: "- Name: Pip", new_string: "- Name: Juniper" }],
          }),
        ],
        "Juniper",
      ),
    ).toBe(true);
    const kept =
      "*** Begin Patch\n*** Update File: IDENTITY.md\n-- Name: Juniper\n-- Creature: owl\n+- Name: Juniper\n+- Creature: fox\n*** End Patch";
    expect(nameWritten([own("apply_patch", { input: kept })], "Juniper")).toBe(false);
    // Only the run's last change of the Name line counts: after Pip to Juniper, then Juniper to
    // Maple, Juniper put back by another writer isn't the run's. Edits of other lines after it, or
    // of lines around a Name line left as it was, don't take it away.
    const rename = (from: string, to: string) =>
      own("edit", { path: "IDENTITY.md", oldText: `- Name: ${from}`, newText: `- Name: ${to}` });
    const both = [rename("Pip", "Juniper"), rename("Juniper", "Maple")];
    const other = own("edit", {
      path: "IDENTITY.md",
      oldText: "- Vibe: calm",
      newText: "- Vibe: odd",
    });
    expect(nameWritten(both, "Juniper")).toBe(false);
    expect(nameWritten([...both, other], "Maple")).toBe(true);
    expect(nameWritten([rename("Pip", "Juniper"), other], "Juniper")).toBe(true);
    const around = own("edit", { path: "IDENTITY.md", ...spans });
    expect(nameWritten([rename("Pip", "Juniper"), around], "Juniper")).toBe(true);
    // A later write that took the Name line away leaves the run no name, whatever puts Juniper
    // back: an edit of the line to text without one, a whole file without it, a patch removing it.
    const removed = [
      own("edit", { path: "IDENTITY.md", oldText: "- Name: Juniper\n", newText: "" }),
      own("write", { path: "IDENTITY.md", content: "- Creature: owl\n" }),
      own("apply_patch", {
        input: "*** Begin Patch\n*** Update File: IDENTITY.md\n-- Name: Juniper\n*** End Patch",
      }),
    ];
    for (const removal of removed)
      expect(nameWritten([rename("Pip", "Juniper"), removal], "Juniper")).toBe(false);
  });
});

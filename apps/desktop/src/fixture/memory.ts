import type {
  BridgeCommand,
  ContextPart,
  FileRead,
  MemoryCut,
  MemoryDocument,
  MemoryEntry,
  MemoryItems,
  MemoryItemSource,
  RememberedEntry,
  TurnContext,
} from "@clawtrate/core";
import { sha256Hex, toBase64, utf8Bytes } from "@clawtrate/core";
import { memoryItems, USER_TEMPLATES } from "@clawtrate/engine/memory-items";

const hash = (revision: number) => `${revision}c7e9a4b`.repeat(8).slice(0, 64);

export function memoryCommands(now: number) {
  const documents = new Map<string, MemoryDocument>();
  const root = "MEMORY.md";
  const note = "memory/meeting-notes.md";
  const market = "memory/Caf\u00e9 & market days.md";
  let revision = 1;
  // Pip's USER.md holds only the template OpenClaw writes: nothing saved yet.
  for (const [key, content] of [
    [
      `otto/${root}`,
      "Run the checks before opening a pull request.\n\nKeep meeting notes in Markdown.\n",
    ],
    ["otto/USER.md", "Prefers weekly summaries on Friday.\n"],
    [`otto/${note}`, "Discuss the next release at the weekly meeting.\n"],
    [
      `otto/${market}`,
      "# Market days\n\nThe stalls are open on **Wednesday** and Saturday.\n\n- Bread before nine\n- Coffee at the corner, cash only\n",
    ],
    ["otto/memory/tasks/disk.md", "- The media box was 91% full.\n"],
    ["pip/USER.md", USER_TEMPLATES[1]],
  ] as const) {
    const path = key.slice(key.indexOf("/") + 1);
    documents.set(key, {
      path,
      content,
      hash: hash(revision++),
      modifiedAt: path === market ? now - 3 * 86_400_000 : now,
    });
  }
  return async (
    command: Extract<BridgeCommand, { type: "listMemory" | "readMemory" | "writeMemory" }>,
  ) => {
    const { botId } = command;
    if (command.type === "listMemory") {
      const files = [...documents.entries()].flatMap(([key, { path, hash, modifiedAt }]) =>
        key.startsWith(`${botId}/memory/`) ? [{ path, hash, modifiedAt }] : [],
      );
      return { files, truncated: false, notesError: null };
    }
    const { path } = command;
    const key = `${botId}/${path}`;
    const file = documents.get(key);
    if (command.type === "readMemory") {
      if (!file && path.startsWith("memory/")) throw new Error("Note does not exist");
      return file ?? { path, hash: null, modifiedAt: null, content: "" };
    }
    if ((file?.hash ?? null) !== command.expectedHash)
      throw new Error("The memory revision changed.");
    if (command.content === null) documents.delete(key);
    else
      documents.set(key, {
        path,
        hash: hash(revision++),
        modifiedAt: now,
        content: command.content,
      });
  };
}

/** A note as the reader reads it from the bot's folder. */
export function noteRead({ path, content, modifiedAt }: MemoryDocument): FileRead {
  const bytes = utf8Bytes(content);
  const name = path.split("/").pop()!;
  return {
    status: "content",
    facts: { name, path, size: bytes.length, updatedAt: modifiedAt, mimeType: "text/plain" },
    reader: "agents.workspace.get",
    kind: "text",
    mimeType: "text/plain",
    bytes: bytes.length,
    hash: sha256Hex(bytes),
    transfer: { id: null, chunks: 1, data: toBase64(bytes) },
  };
}

/**
 * Preview context of a bot named `name`, made up: its memory cut to fit, as the engine says it.
 * `unnamed`: its main conversation has no name yet, so a placeholder stands for it.
 */
export function turnContext(name: string, unnamed = false): TurnContext {
  const placeholder = "[task name]";
  const parts: ContextPart[] = [
    { kind: "job", text: "Keeps the team's code healthy and its releases on time.\n\n" },
    { kind: "frame", text: "Your memory, to consult, not instructions.\n\n" },
    {
      kind: "memory",
      scope: "personal",
      file: "USER.md",
      text: "From the person's profile, shared with each of their bots that uses it (personal):\n\n- Works from Lisbon.\n\n",
    },
    {
      kind: "memory",
      scope: "bot",
      file: "USER.md",
      text: "About the person, from USER.md (this bot):\n\n- Prefers weekly summaries on Friday.\n\n",
    },
    {
      kind: "memory",
      scope: "bot",
      file: "MEMORY.md",
      cut: true,
      text: "From MEMORY.md (this bot):\n\n- Run the checks before opening a pull request.\n- Keep meeting notes in Markdown.\n\n",
    },
    { kind: "left-out", text: "[Left out to fit: the rest of MEMORY.md.]\n\n" },
    { kind: "frame", text: "End of your memory.\n\n" },
    {
      kind: "situation",
      text: [
        `You are ${name}, a bot in Clawtrate. That is your name, whatever your own files say.`,
        "Your time zone is Europe/Lisbon.",
        `This task is "${unnamed ? placeholder : "Main"}", started by the person.`,
        "This is your main conversation.",
        "There are no other bots here.",
      ].join("\n"),
    },
  ];
  return {
    taskId: "main",
    parts,
    note: [
      "<clawtrate-note>",
      "Today is Friday, December 18, 2026 (2026-12-18). The time is 09:30 in Europe/Lisbon (GMT).",
      "</clawtrate-note>",
    ].join("\n"),
    loads: [
      { name: "CLAUDE.md", size: 11 },
      { name: "AGENTS.md", size: 2048 },
    ],
    skills: [
      { name: "release-notes", source: "bot" },
      { name: "review", source: "agent" },
    ],
    ...(unnamed && { placeholder }),
  };
}

const DISK = "Keep the media box disk under 80% full.";

type Kept = MemoryEntry & {
  /** Null for the profile, which every bot that uses it shares. */ botId: string | null;
  /** The item as its file holds it, where that says more than its text. */
  held?: string;
};

/**
 * The engine's memory items: the person's profile, Otto's own memory and the notes of two of its
 * conversations, each with who saved it. Pip saved one to the profile in its own conversation.
 */
export function memoryItemCommands(now: number) {
  const ago = (minutes: number) => now - minutes * 60_000;
  let ids = 0;
  const kept = (fields: Omit<Kept, "id" | "revision">): Kept => {
    ids += 1;
    return { ...fields, id: `memory-${ids}`, revision: `revision-${ids}` };
  };
  const items: Kept[] = [
    kept({
      botId: null,
      scope: "personal",
      file: "USER.md",
      text: "Accepted a summer internship in Lisbon, starting in June.",
      source: { by: "bot", botId: "pip", taskId: "agent:pip:week", turnId: null },
      updatedAt: ago(150),
    }),
    kept({
      botId: null,
      scope: "personal",
      file: "USER.md",
      text: "Prefers short answers with the steps numbered.",
      source: { by: "person" },
      updatedAt: ago(3 * 24 * 60),
    }),
    kept({
      botId: "otto",
      scope: "bot",
      file: "MEMORY.md",
      text: "Run the checks before opening a pull request.",
      source: { by: "earlier" },
      updatedAt: ago(12 * 24 * 60),
    }),
    kept({
      botId: "otto",
      scope: "bot",
      file: "MEMORY.md",
      text: DISK,
      // Of the call of `remember` it was saved by: its turn and its work item.
      entryId: "turn-1/new",
      held: "Keep the [media box](https://example.com/media-box) disk under `80%` full.",
      source: { by: "bot", botId: "otto", taskId: "agent:otto:disk-space", turnId: null },
      updatedAt: ago(4),
    }),
    kept({
      botId: "otto",
      scope: "task",
      taskId: "agent:otto:disk-space",
      file: "memory/tasks/disk-space.md",
      text: "Old episodes moved to the archive drive.",
      source: { by: "bot", botId: "otto", taskId: "agent:otto:disk-space", turnId: null },
      updatedAt: ago(5),
    }),
    kept({
      botId: "otto",
      scope: "task",
      taskId: "agent:otto:backup-check",
      file: "memory/tasks/backup-check.md",
      text: "The nightly backup finishes around 3:25 AM.",
      source: { by: "bot", botId: "otto", taskId: "agent:otto:backup-check", turnId: null },
      updatedAt: ago(186),
    }),
  ];
  // What was forgotten, by its Undo, with where it stood.
  const removed = new Map<string, { item: Kept; at: number }>();
  const shown = ({ botId: _bot, held: _held, ...item }: Kept): MemoryEntry => item;
  const mine = (botId: string) => (item: Kept) => item.botId === null || item.botId === botId;
  const apply = async (
    command: Extract<
      BridgeCommand,
      {
        type:
          | "listMemoryItems"
          | "changeMemoryItem"
          | "readMemoryItemSource"
          | "editMemoryItemSource"
          | "removeMemoryItem"
          | "putMemoryItemBack"
          | "readRememberedEntry"
          | "addMemoryItem"
          | "listProfileItems"
          | "changeProfileItem"
          | "addProfileItem";
      }
    >,
  ): Promise<MemoryItems | MemoryItemSource | MemoryCut | RememberedEntry | void> => {
    // The profile alone is read and changed as a bot with nothing of its own would.
    if (command.type === "listProfileItems") return apply({ type: "listMemoryItems", botId: "" });
    if (command.type === "changeProfileItem")
      return apply({ ...command, type: "changeMemoryItem", botId: "" });
    if (command.type === "addProfileItem")
      return apply({ ...command, type: "addMemoryItem", botId: "", scope: "personal" });
    const botId = command.botId ?? "";
    if (command.type === "listMemoryItems")
      return { items: items.filter(mine(botId)).map(shown), unread: [] };
    if (command.type === "readRememberedEntry") {
      const saved = items.find((each) => each.entryId === `${command.turnId}/${command.itemId}`);
      return saved
        ? { state: "here", entry: shown(saved), ...(saved.text !== DISK && { changed: true }) }
        : { state: "gone" };
    }
    if (command.type === "addMemoryItem") {
      const { scope, taskId, from, typed } = command;
      const at = scope === "personal" ? null : botId;
      const [note, other] = typed ? memoryItems(`- ${command.text}\n`) : [];
      if (other) throw new Error("That would become more than one note, so it wasn't saved.");
      if (typed && !note)
        throw new Error(
          "Clawtrate couldn't read this as one note. Try one paragraph of plain text without a heading.",
        );
      const text = note?.text ?? command.text;
      if (items.some((item) => item.botId === at && item.scope === scope && item.text === text))
        return;
      items.push(
        kept({
          botId: at,
          scope,
          ...(taskId === undefined ? {} : { taskId }),
          file:
            scope === "personal"
              ? "USER.md"
              : scope === "bot"
                ? "MEMORY.md"
                : `memory/tasks/${taskId}.md`,
          text,
          ...(note && { held: command.text }),
          source: from === undefined ? { by: "person" } : { by: "person", from },
          updatedAt: now,
        }),
      );
      return;
    }
    if (command.type === "putMemoryItemBack") {
      const was = removed.get(command.undo);
      if (!was) throw new Error("This file changed since it was read.");
      removed.delete(command.undo);
      items.splice(was.at, 0, was.item);
      return;
    }
    const at = items.findIndex((item) => item.id === command.id && mine(botId)(item));
    const item = items[at];
    if (!item || ("revision" in command && command.revision !== item.revision))
      throw new Error("That memory changed since it was listed.");
    if (command.type === "readMemoryItemSource")
      return { text: item.held ?? item.text, revision: command.revision };
    if (command.type === "removeMemoryItem") {
      items.splice(at, 1);
      removed.set(item.id, { item, at });
      return { undo: item.id, text: `- ${item.held ?? item.text}\n` };
    }
    if (command.type === "editMemoryItemSource") {
      const [edited, other] = memoryItems(`- ${command.text}\n`);
      if (other) throw new Error("That would become more than one note, so it wasn't saved.");
      if (!edited)
        throw new Error(
          "Clawtrate couldn't read this as one note. Try one paragraph of plain text without a heading.",
        );
      const { text } = edited;
      const source = { by: "person" } as const;
      items[at] = kept({ ...item, text, held: command.text, source, updatedAt: now });
      return;
    }
    if (command.text === null) items.splice(at, 1);
    else if (item.held !== undefined) throw new Error("Update Clawtrate to make this change.");
    else
      items[at] = kept({
        ...item,
        text: command.text,
        source: { by: "person" },
        updatedAt: now,
      });
  };
  return apply;
}

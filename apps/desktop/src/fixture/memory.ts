import type { BridgeCommand, ContextPart, MemoryDocument, TurnContext } from "@clawtrate/core";
import { USER_TEMPLATES } from "@clawtrate/engine/memory-items";

const hash = (revision: number) => `${revision}c7e9a4b`.repeat(8).slice(0, 64);

export function memoryCommands(now: number) {
  const documents = new Map<string, MemoryDocument>();
  const root = "MEMORY.md";
  const note = "memory/meeting-notes.md";
  let revision = 1;
  // Pip's USER.md holds only the template OpenClaw writes: nothing saved yet.
  for (const [key, content] of [
    [
      `otto/${root}`,
      "Run the checks before opening a pull request.\n\nKeep meeting notes in Markdown.\n",
    ],
    ["otto/USER.md", "Prefers weekly summaries on Friday.\n"],
    [`otto/${note}`, "Discuss the next release at the weekly meeting.\n"],
    ["pip/USER.md", USER_TEMPLATES[1]],
  ] as const) {
    const path = key.slice(key.indexOf("/") + 1);
    documents.set(key, {
      path,
      content,
      hash: hash(revision++),
      modifiedAt: now,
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

/** Preview context of a bot named `name`, made up: its memory cut to fit, as the engine says it. */
export function turnContext(name: string): TurnContext {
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
        'This task is "Main", started by the person.',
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
    rules: { deny: ["shell", "mcp__mail__send"] },
    ruleStatus: { deny: { shell: "bypassable", mcp__mail__send: "bypassable" } },
  };
}

// What a turn's input becomes for Codex, and what Codex's work items become for us.

import { isAbsolute, sep } from "node:path";
import type {
  ChangedFile,
  SteerInput,
  TurnFile,
  TurnInput,
  WorkItemKind,
  WorkItemStatus,
} from "../adapter.ts";
import { turnText } from "../context.ts";
import { ENGINE_RECEIPT, proofIn, startedTaskOf } from "../engine-tools.ts";

/**
 * Whether a done call of the engine's own tool hands the engine's receipt back with its item, so the
 * engine marks it as its own call once done. A run of the real `codex app-server` showed it keeps
 * the receipt in the call's result `_meta`; the engine issues none while it is off.
 */
export const CODEX_ENGINE_RECEIPTS = true;
import { isPicture, withPictureNames } from "../files.ts";
import { resultText } from "../text.ts";
import type { FileUpdateChange } from "./protocol/v2/FileUpdateChange.ts";
import type { ThreadItem } from "./protocol/v2/ThreadItem.ts";
import type { UserInput } from "./protocol/v2/UserInput.ts";

export function textInput(text: string): UserInput {
  return { type: "text", text, text_elements: [] };
}

/**
 * A turn's or a steer's input: the conversation so far, when given, and the note first, then any
 * other file named by its path in a marked line, then the tasks the person linked in another marked
 * line, then the person's words (a command's words first, those lines after); each picture goes as
 * a picture Codex reads itself.
 */
export function turnInput(
  input: SteerInput & Pick<TurnInput, "context" | "history" | "command">,
): UserInput[] {
  const pictures: TurnFile[] = [];
  const others: TurnFile[] = [];
  for (const file of input.files ?? []) (isPicture(file) ? pictures : others).push(file);
  const text = turnText(
    { ...input, text: withPictureNames(input.text, pictures, input.command) },
    others,
  );
  return [
    ...(text === "" ? [] : [textInput(text)]),
    ...pictures.map((file): UserInput => ({ type: "localImage", path: file.path })),
  ];
}

export interface WorkItemView {
  readonly kind: WorkItemKind;
  readonly status: WorkItemStatus;
  readonly title: string;
  readonly detail?: string;
  readonly input?: unknown;
  readonly changes?: readonly ChangedFile[];
  readonly reads?: readonly string[];
  readonly startedTaskId?: string;
  readonly engineReceipt?: string;
}

const OUTPUT_LINES = 10;

/** What a change did to its files: a move removes the old path and makes the new one. */
function changedFiles(change: FileUpdateChange): ChangedFile[] {
  const { path, kind } = change;
  if (kind.type === "add") return [{ path, kind: "made" }];
  if (kind.type === "delete") return [{ path, kind: "removed" }];
  if (kind.move_path === null) return [{ path, kind: "changed" }];
  return [
    { path, kind: "removed" },
    { path: kind.move_path, kind: "made" },
  ];
}

/** A command's words that change its folder on the way: `cd` and its kin as words of their own. */
const CHANGES_FOLDER = /(?<![\w./-])(?:cd|chdir|pushd|popd)(?![\w./-])/;

/**
 * The files a command that ended well read, as Codex reads them out of its words: only what it calls
 * a read, never a search or a command it can't tell. A path from the command's folder is joined to
 * it as it is, its `..` kept. A command that changes folder says nothing sure of where such a path
 * starts, so only its whole paths count.
 */
function commandReads(item: Extract<ThreadItem, { type: "commandExecution" }>): string[] {
  if (item.exitCode !== 0) return [];
  const moves = CHANGES_FOLDER.test(item.command);
  return (item.commandActions ?? []).flatMap((action) => {
    if (action.type !== "read") return [];
    if (isAbsolute(action.path)) return [action.path];
    return moves ? [] : [`${item.cwd}${sep}${action.path}`];
  });
}

/** Whether Codex calls everything a command that ended well did a read, a listing or a search. */
function onlyReads(item: Extract<ThreadItem, { type: "commandExecution" }>): boolean {
  const actions = item.commandActions ?? [];
  return (
    item.exitCode === 0 &&
    actions.length > 0 &&
    actions.every(({ type }) => type === "read" || type === "listFiles" || type === "search")
  );
}

/**
 * A work item as shown, or null for what is not one (messages, the person's own input, the rest).
 * `hide` hides secrets before a command's output is cut, so a cut never leaves part of one.
 * `engineServer`: the engine's tool server's name, whose calls may name a task they started.
 */
export function workItem(
  item: ThreadItem,
  completed: boolean,
  hide: (text: string) => string = (text) => text,
  engineServer?: string,
  receipts: boolean = CODEX_ENGINE_RECEIPTS,
): WorkItemView | null {
  const status = (itemStatus?: string): WorkItemStatus =>
    !completed
      ? "running"
      : itemStatus === "failed" || itemStatus === "declined"
        ? "failed"
        : "completed";
  switch (item.type) {
    case "commandExecution": {
      const output = item.aggregatedOutput && hide(item.aggregatedOutput).trimEnd();
      const tail = output?.split("\n").slice(-OUTPUT_LINES).join("\n");
      const ended = status(item.status);
      const reads = ended === "completed" ? commandReads(item) : [];
      const shown = {
        kind: "command",
        status: ended,
        title: item.command,
        input: { command: item.command, cwd: item.cwd },
        ...(reads.length > 0 && { reads }),
        ...(ended === "completed" && onlyReads(item) && { onlyReads: true }),
      } as const;
      return completed && tail ? { ...shown, detail: tail } : shown;
    }
    case "fileChange": {
      const title = item.changes.map((change) => change.path).join(", ");
      const shown = status(item.status);
      const changes = item.changes
        .flatMap(changedFiles)
        .map((change) => (shown === "failed" ? { ...change, applied: false as const } : change));
      return { kind: "file_change", status: shown, title, changes };
    }
    case "webSearch": {
      const { action } = item;
      // Codex names a page it opened or looked in as this item's query.
      return (action?.type === "openPage" || action?.type === "findInPage") && action.url
        ? { kind: "tool_call", status: status(), title: "WebFetch", detail: action.url }
        : { kind: "search", status: status(), title: item.query };
    }
    case "imageView": {
      const { path } = item;
      return { kind: "tool_call", status: status(), title: "Read", detail: path, reads: [path] };
    }
    case "mcpToolCall": {
      const shown = {
        kind: "tool_call",
        status: status(item.status),
        title: `${item.server}: ${item.tool}`,
        input: item.arguments,
      } as const;
      // The engine's receipt, on a done call of its own server only: the engine checks it is its own.
      const receipt =
        receipts && shown.status !== "running" && item.server === engineServer
          ? proofIn(item.result?._meta, ENGINE_RECEIPT)
          : undefined;
      const answered = receipt === undefined ? shown : { ...shown, engineReceipt: receipt };
      if (shown.status === "failed") {
        const why = item.error?.message || resultText(item.result?.content);
        return why ? { ...answered, detail: hide(why) } : answered;
      }
      // Only the engine's own server names a task it started, on that call's own result.
      const ours = shown.status === "completed" && item.server === engineServer;
      const started = ours ? startedTaskOf(item.result?.content) : undefined;
      return started === undefined ? answered : { ...answered, startedTaskId: started };
    }
    case "dynamicToolCall":
      return {
        kind: "tool_call",
        status: status(item.status),
        title: item.tool,
        input: item.arguments,
      };
    case "reasoning": {
      const summary = item.summary.join("\n");
      const shown = { kind: "thinking", status: status(), title: "Thinking" } as const;
      return completed && summary ? { ...shown, detail: summary } : shown;
    }
    default:
      return null;
  }
}

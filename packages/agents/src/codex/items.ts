// What a turn's input becomes for Codex, and what Codex's work items become for us.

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
import { isPicture } from "../files.ts";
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
  const text = turnText(input, others);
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
      const shown = {
        kind: "command",
        status: status(item.status),
        title: item.command,
        input: { command: item.command, cwd: item.cwd },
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
    case "webSearch":
      return { kind: "search", status: status(), title: item.query };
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

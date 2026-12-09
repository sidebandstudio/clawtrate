// What a turn's input becomes for Codex, and what Codex's work items become for us.

import type {
  SteerInput,
  TurnFile,
  TurnInput,
  WorkItemKind,
  WorkItemStatus,
} from "../adapter.ts";
import { withContext } from "../context.ts";
import { isPicture, withFiles } from "../files.ts";
import type { ThreadItem } from "./protocol/v2/ThreadItem.ts";
import type { UserInput } from "./protocol/v2/UserInput.ts";

export function textInput(text: string): UserInput {
  return { type: "text", text, text_elements: [] };
}

/**
 * A turn's or a steer's input: the note first, then any other file named by its path in a marked
 * line, then the person's words; each picture goes as a picture Codex reads itself.
 */
export function turnInput(input: SteerInput & Pick<TurnInput, "context">): UserInput[] {
  const pictures: TurnFile[] = [];
  const others: TurnFile[] = [];
  for (const file of input.files ?? []) (isPicture(file) ? pictures : others).push(file);
  const text = withContext({ ...input, text: withFiles(input.text, others) });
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
}

const OUTPUT_LINES = 10;

/**
 * A work item as shown, or null for what is not one (messages, the person's own input, the rest).
 * `hide` hides secrets before a command's output is cut, so a cut never leaves part of one.
 */
export function workItem(
  item: ThreadItem,
  completed: boolean,
  hide: (text: string) => string = (text) => text,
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
      const shown = { kind: "command", status: status(item.status), title: item.command } as const;
      return completed && tail ? { ...shown, detail: tail } : shown;
    }
    case "fileChange": {
      const title = item.changes.map((change) => change.path).join(", ");
      return { kind: "file_change", status: status(item.status), title };
    }
    case "webSearch":
      return { kind: "search", status: status(), title: item.query };
    case "mcpToolCall":
      return {
        kind: "tool_call",
        status: status(item.status),
        title: `${item.server}: ${item.tool}`,
      };
    case "dynamicToolCall":
      return { kind: "tool_call", status: status(item.status), title: item.tool };
    case "reasoning": {
      const summary = item.summary.join("\n");
      const shown = { kind: "thinking", status: status(), title: "Thinking" } as const;
      return completed && summary ? { ...shown, detail: summary } : shown;
    }
    default:
      return null;
  }
}

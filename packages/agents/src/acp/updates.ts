// What the agent's `session/update` notifications become inside one turn: its words as messages,
// cut into a new message around each tool call, its thinking, and its tool calls as work items.

import type {
  AgentEvent,
  ChangedFile,
  MessageEvent,
  WorkItemEvent,
  WorkItemKind,
  WorkItemStatus,
} from "../adapter.ts";
import { cleanText } from "../text.ts";
import { usageCount } from "../usage.ts";
import { isRecord, text } from "./protocol.ts";

/** The longest title a work item shows. */
export const WORK_TITLE_MAX_CHARS = 200;

const KINDS: Readonly<Record<string, WorkItemKind>> = {
  execute: "command",
  edit: "file_change",
  delete: "file_change",
  move: "file_change",
  search: "search",
  fetch: "search",
  think: "thinking",
};

const status = (value: unknown): WorkItemStatus | undefined =>
  value === "completed"
    ? "completed"
    : value === "failed"
      ? "failed"
      : value === "pending" || value === "in_progress"
        ? "running"
        : undefined;

const pathsOf = (locations: unknown): string[] =>
  Array.isArray(locations)
    ? locations.flatMap((location) => text(isRecord(location) ? location.path : undefined) ?? [])
    : [];

function changes(kind: WorkItemKind, locations: unknown): ChangedFile[] | undefined {
  if (kind !== "file_change") return undefined;
  const paths = pathsOf(locations);
  return paths.length === 0 ? undefined : paths.map((path) => ({ path, kind: "changed" }));
}

/** A read's title: it is recorded as Claude Code records one, its file as its detail. */
const READ_TITLE = "Read";

/** A tool call's work item, by its turn and the agent's id for the call. */
export const toolItemId = (turnId: string, callId: string): string => `${turnId}:tool:${callId}`;

/** A step as it shows: the changes of one that failed were not made. */
const asEnded = (item: WorkItemEvent): WorkItemEvent =>
  item.status === "failed" && item.changes
    ? { ...item, changes: item.changes.map((change) => ({ ...change, applied: false as const })) }
    : item;

/** A question consumes text as it arrives, without building a transcript of the turn. */
export type QuestionChunk = (kind: "message" | "thinking", text: string) => void;

/** One turn's view of the agent's updates. */
export class TurnUpdates {
  readonly #turnId: string;
  #messages = 0;
  #message: MessageEvent | null = null;
  #thought: WorkItemEvent | null = null;
  #thoughts = 0;
  readonly #tools = new Map<string, WorkItemEvent>();
  /** The calls the agent itself reported as reads. */
  readonly #reads = new Set<string>();

  readonly #question: QuestionChunk | undefined;

  constructor(turnId: string, question?: QuestionChunk) {
    this.#question = question;
    this.#turnId = turnId;
  }

  /** The events one update makes; none for one that is not about the turn's work. */
  apply(update: unknown): AgentEvent[] {
    if (!isRecord(update)) return [];
    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        const piece =
          isRecord(update.content) && update.content.type === "text"
            ? text(update.content.text)
            : undefined;
        if (piece === undefined || piece === "") return [];
        if (this.#question) {
          this.#question("message", piece);
          return [];
        }
        const events = this.#closeThought();
        const id = this.#message?.id ?? `${this.#turnId}:message:${++this.#messages}`;
        const so = this.#message?.text ?? "";
        this.#message = {
          type: "message",
          turnId: this.#turnId,
          id,
          text: so + piece,
          streaming: true,
        };
        return [...events, this.#message];
      }
      case "agent_thought_chunk": {
        const piece =
          isRecord(update.content) && update.content.type === "text"
            ? text(update.content.text)
            : undefined;
        if (piece === undefined || piece === "") return [];
        if (this.#question) {
          this.#question("thinking", piece);
          return [];
        }
        const events = this.#closeMessage();
        const id = this.#thought?.id ?? `${this.#turnId}:thinking:${++this.#thoughts}`;
        const detail = (this.#thought?.detail ?? "") + piece;
        this.#thought = {
          type: "work_item",
          turnId: this.#turnId,
          id,
          kind: "thinking",
          status: "running",
          title: "Thinking",
          detail,
        };
        return [...events, this.#thought];
      }
      case "usage_update": {
        // Its cost is the conversation's so far. What it says of tokens is how full the
        // conversation is, which counts nothing used.
        const cost = isRecord(update.cost) ? update.cost : {};
        const count = usageCount({ cost: { amount: cost.amount, unit: cost.currency } });
        if (count === undefined) return [];
        return [{ type: "usage", turnId: this.#turnId, of: "conversation", count }];
      }
      case "tool_call":
      case "tool_call_update": {
        const callId = text(update.toolCallId);
        if (callId === undefined || callId === "") return [];
        const events = [...this.#closeMessage(), ...this.#closeThought()];
        // An update of a call never announced still shows, under what it says of itself.
        const known = this.#tools.get(callId);
        const kind = known?.kind ?? KINDS[text(update.kind) ?? ""] ?? "tool_call";
        // A call is a read only when the agent reported it as one. A later report that leaves
        // the kind out keeps what the call was.
        const reported = text(update.kind);
        const read =
          kind === "tool_call" &&
          (reported === undefined ? this.#reads.has(callId) : reported === "read");
        if (read) this.#reads.add(callId);
        else this.#reads.delete(callId);
        const title = read
          ? READ_TITLE
          : cleanText(text(update.title) ?? "", WORK_TITLE_MAX_CHARS) ||
            known?.title ||
            "Tool call";
        const named = pathsOf(update.locations);
        const reads = !read ? undefined : named.length > 0 ? named : known?.reads;
        const path = read ? (named[0] ?? known?.detail) : undefined;
        const fileChanges = changes(kind, update.locations) ?? known?.changes;
        const item: WorkItemEvent = {
          type: "work_item",
          turnId: this.#turnId,
          id: toolItemId(this.#turnId, callId),
          kind,
          status: status(update.status) ?? known?.status ?? "running",
          title,
          ...(path === undefined ? {} : { detail: path }),
          ...(reads === undefined ? {} : { reads }),
          ...(update.rawInput !== undefined
            ? { input: update.rawInput }
            : known?.input !== undefined
              ? { input: known.input }
              : {}),
          ...(fileChanges === undefined ? {} : { changes: fileChanges }),
        };
        const shown = asEnded(item);
        this.#tools.set(callId, shown);
        return [...events, shown];
      }
      default:
        return [];
    }
  }

  /** How a call that already shows as running ended, by `update`, and nothing else it says. */
  endOf(update: Record<string, unknown>): AgentEvent[] {
    if (update.sessionUpdate !== "tool_call_update") return [];
    const callId = text(update.toolCallId) ?? "";
    const known = this.#tools.get(callId);
    const ended = status(update.status);
    if (known?.status !== "running" || ended === undefined || ended === "running") return [];
    const shown = asEnded({ ...known, status: ended });
    this.#tools.set(callId, shown);
    return [shown];
  }

  /** What the turn's end, or a no, closes as done: its last message and its thinking. */
  finish(): AgentEvent[] {
    return [...this.#closeMessage(), ...this.#closeThought()];
  }

  #closeMessage(): AgentEvent[] {
    const message = this.#message;
    this.#message = null;
    return message === null ? [] : [{ ...message, streaming: false }];
  }

  #closeThought(): AgentEvent[] {
    const thought = this.#thought;
    this.#thought = null;
    return thought === null ? [] : [{ ...thought, status: "completed" }];
  }
}

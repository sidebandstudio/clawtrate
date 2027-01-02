// What pi's events become inside one turn (pi.dev/docs: json, message-types): each text block of
// its replies a message of its own, each thinking block a thinking item, each tool it runs a work
// item, and what its replies used, added up for the turn.

import type {
  AgentEvent,
  ChangedFile,
  MessageEvent,
  TokensUsed,
  WorkItemEvent,
  WorkItemKind,
} from "../adapter.ts";
import { isRecord, text } from "../acp/protocol.ts";
import { cleanText } from "../text.ts";
import { addTokens, NO_TOKENS, usageCount } from "../usage.ts";

/** The longest title a work item shows. */
export const PI_TITLE_MAX_CHARS = 200;

/** A tool call's work item, by its turn and pi's id for the call. */
export const piToolItemId = (turnId: string, callId: string): string => `${turnId}:tool:${callId}`;

/** How pi says a reply was cut off (`StopReason` in pi's `packages/ai/src/types.ts`). */
const CUT_OFF: ReadonlySet<string> = new Set(["aborted", "error", "length"]);

/** What pi counts costs in: its price list is in US dollars. */
const COST_UNIT = "USD";

const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;

/** What one reply of pi's says it used: its tokens, and what pi reckons they cost. */
function usedBy(usage: unknown): { readonly tokens: TokensUsed; readonly cost: number } {
  if (!isRecord(usage)) return { tokens: NO_TOKENS, cost: 0 };
  const cost = isRecord(usage.cost) ? count(usage.cost.total) : 0;
  return {
    // pi's `input` leaves out what was read from the cache and what was written to it.
    tokens: {
      read: count(usage.input) + count(usage.cacheWrite),
      reread: count(usage.cacheRead),
      written: count(usage.output),
    },
    cost,
  };
}

/** A tool's card, from its name and its arguments as pi gives them. */
export function describePiTool(
  name: string,
  args: unknown,
): Pick<WorkItemEvent, "kind" | "title" | "detail" | "changes" | "reads"> {
  const field = (key: string) => {
    const value = isRecord(args) ? args[key] : undefined;
    return typeof value === "string" && value !== "" ? value : undefined;
  };
  const titled = (kind: WorkItemKind, title: string | undefined) => ({
    kind,
    title: cleanText(title ?? name, PI_TITLE_MAX_CHARS) || name,
  });
  switch (name) {
    case "bash":
    case "powershell":
      return titled("command", field("command"));
    case "edit":
    case "write": {
      const path = field("path");
      const changes: ChangedFile[] = path === undefined ? [] : [{ path, kind: "changed" }];
      return { ...titled("file_change", path), changes };
    }
    case "read": {
      const path = field("path");
      return { ...titled("tool_call", "Read"), ...(path ? { detail: path, reads: [path] } : {}) };
    }
    case "grep":
    case "find":
    case "ls": {
      const detail = field("pattern") ?? field("path");
      return { ...titled("tool_call", name), ...(detail ? { detail } : {}) };
    }
    default: {
      const detail = field("path") ?? field("url") ?? field("description");
      return { ...titled("tool_call", name), ...(detail ? { detail } : {}) };
    }
  }
}

/** One open block of a reply: its message or its thinking item, by the block's index. */
type Block = { kind: "text"; event: MessageEvent } | { kind: "thinking"; event: WorkItemEvent };

/** How the turn's last reply ended, as pi said it: the reason, and its error's words. */
export interface LastReply {
  readonly stopReason: string | undefined;
  readonly errorMessage: string | undefined;
}

/**
 * One turn's view of pi's events. A reply's text or thinking shows while it streams; its end gives
 * the words pi settled on, whatever came before them.
 */
export class PiTurnEvents {
  readonly #turnId: string;
  #messages = 0;
  #thoughts = 0;
  /** The reply under way's open blocks, by their index in it. */
  readonly #blocks = new Map<number, Block>();
  /** The index of each block of the reply under way that was shown, open or closed. */
  readonly #opened = new Set<number>();
  readonly #tools = new Map<string, WorkItemEvent>();
  #used: TokensUsed = NO_TOKENS;
  #cost = 0;
  #last: LastReply | undefined;
  #compactions = 0;
  #compaction: WorkItemEvent | undefined;
  /** How many tools the turn ran, by pi's word. */
  ran = 0;

  constructor(turnId: string) {
    this.#turnId = turnId;
  }

  /** How the turn's last reply ended; undefined before one has. */
  get last(): LastReply | undefined {
    return this.#last;
  }

  /** The events one of pi's records makes; none for one that is not about the turn's work. */
  apply(event: Readonly<Record<string, unknown>>): AgentEvent[] {
    switch (event.type) {
      case "message_start": {
        // A new reply: what was open of the one before it is over.
        if (!isRecord(event.message) || event.message.role !== "assistant") return [];
        const closed = this.#closeAll();
        this.#opened.clear();
        return closed;
      }
      case "message_update":
        return isRecord(event.assistantMessageEvent)
          ? this.#update(event.assistantMessageEvent)
          : [];
      case "message_end":
        return isRecord(event.message) && event.message.role === "assistant"
          ? this.#ended(event.message)
          : [];
      case "tool_execution_start":
      case "tool_execution_end":
        return this.#tool(event);
      case "compaction_start":
        return this.#compactionStarted();
      case "compaction_end":
        return this.#compactionEnded(event);
      default:
        return [];
    }
  }

  /** What the turn's end closes as done: what is open of its last reply. */
  finish(): AgentEvent[] {
    return this.#closeAll();
  }

  #update(update: Readonly<Record<string, unknown>>): AgentEvent[] {
    const { type } = update;
    const index = typeof update.contentIndex === "number" ? update.contentIndex : undefined;
    if (index === undefined) return [];
    if (type === "text_start" || type === "thinking_start") {
      const kind = type === "text_start" ? "text" : "thinking";
      return [...this.#close(index), ...this.#open(index, kind, "")];
    }
    if (type === "text_delta" || type === "thinking_delta") {
      const kind = type === "text_delta" ? "text" : "thinking";
      const piece = text(update.delta) ?? "";
      const block = this.#blocks.get(index);
      if (block?.kind !== kind) return [...this.#close(index), ...this.#open(index, kind, piece)];
      return this.#grown(index, block, piece);
    }
    if (type === "text_end" || type === "thinking_end") {
      const kind = type === "text_end" ? "text" : "thinking";
      const whole = text(update.content);
      const block = this.#blocks.get(index);
      // Words stay open until their reply ends, which says whether the model's limit cut them off.
      if (kind === "text") {
        if (block?.kind !== "text")
          return [...this.#close(index), ...this.#open(index, kind, whole ?? "")];
        if (whole !== undefined)
          this.#blocks.set(index, { kind, event: { ...block.event, text: whole } });
        return [];
      }
      if (block?.kind !== kind) return [...this.#close(index), ...this.#given(index, kind, whole)];
      return this.#close(index, whole);
    }
    return [];
  }

  /** A block pi gave whole, none of it streamed: shown at once, done. */
  #given(index: number, kind: Block["kind"], words: string | undefined): AgentEvent[] {
    if (!words) return [];
    this.#open(index, kind, words);
    return this.#close(index);
  }

  /** A new block at `index`, shown once it holds words. */
  #open(index: number, kind: Block["kind"], words: string): AgentEvent[] {
    const turnId = this.#turnId;
    const block: Block =
      kind === "text"
        ? {
            kind,
            event: {
              type: "message",
              turnId,
              id: `${turnId}:message:${++this.#messages}`,
              text: words,
              streaming: true,
            },
          }
        : {
            kind,
            event: {
              type: "work_item",
              turnId,
              id: `${turnId}:thinking:${++this.#thoughts}`,
              kind: "thinking",
              status: "running",
              title: "Thinking",
              detail: words,
            },
          };
    this.#blocks.set(index, block);
    this.#opened.add(index);
    return words === "" ? [] : [block.event];
  }

  #grown(index: number, block: Block, piece: string): AgentEvent[] {
    if (piece === "") return [];
    const grown: Block =
      block.kind === "text"
        ? { kind: "text", event: { ...block.event, text: block.event.text + piece } }
        : {
            kind: "thinking",
            event: { ...block.event, detail: (block.event.detail ?? "") + piece },
          };
    this.#blocks.set(index, grown);
    return [grown.event];
  }

  /** Closes the block at `index`, with the words pi settled on when it gives them. */
  #close(index: number, whole?: string): AgentEvent[] {
    const block = this.#blocks.get(index);
    if (block === undefined) return [];
    this.#blocks.delete(index);
    if (block.kind === "text") {
      const words = whole ?? block.event.text;
      return words === "" ? [] : [{ ...block.event, text: words, streaming: false }];
    }
    const words = whole ?? block.event.detail ?? "";
    return words === "" ? [] : [{ ...block.event, detail: words, status: "completed" }];
  }

  /** Ends the block at `index` as cut off: its words unfinished, its thinking interrupted. */
  #cut(index: number): AgentEvent[] {
    const block = this.#blocks.get(index);
    if (block === undefined) return [];
    this.#blocks.delete(index);
    if (block.kind === "text")
      return block.event.text === ""
        ? []
        : [{ ...block.event, streaming: false, unfinished: true }];
    return block.event.detail ? [{ ...block.event, status: "interrupted" }] : [];
  }

  #closeAll(): AgentEvent[] {
    return [...this.#blocks.keys()].flatMap((index) => this.#close(index));
  }

  /**
   * The end of a reply: each block still open closes with the words its message gives, a block of
   * words or thinking it gives that nothing streamed shows whole, and what the reply used is added
   * to the turn's.
   */
  #ended(message: Readonly<Record<string, unknown>>): AgentEvent[] {
    const content: unknown[] = Array.isArray(message.content) ? message.content : [];
    const wordsOf = (given: unknown, kind: Block["kind"]): string | undefined =>
      !isRecord(given)
        ? undefined
        : kind === "text" && given.type === "text"
          ? text(given.text)
          : kind === "thinking" && given.type === "thinking"
            ? text(given.thinking)
            : undefined;
    this.#last = {
      stopReason: text(message.stopReason),
      errorMessage: text(message.errorMessage),
    };
    // A reply cut off by a stop, a failure or the model's output limit closes nothing as done: what
    // it showed ends unfinished, its thinking interrupted.
    const cut = CUT_OFF.has(this.#last.stopReason ?? "");
    const closing = [...this.#blocks.entries()].flatMap(([index, block]) =>
      cut ? this.#cut(index) : this.#close(index, wordsOf(content[index], block.kind)),
    );
    const unstreamed = content.flatMap((given, index) => {
      if (this.#opened.has(index) || !isRecord(given)) return [];
      const kind = given.type === "text" ? "text" : given.type === "thinking" ? "thinking" : null;
      if (kind === null) return [];
      const words = wordsOf(given, kind);
      if (!cut) return this.#given(index, kind, words);
      if (!words) return [];
      this.#open(index, kind, words);
      return this.#cut(index);
    });
    this.#opened.clear();
    return [...closing, ...unstreamed, ...this.#counted(message.usage)];
  }

  /** What `usage` says was used, added to the turn's, and the turn's whole count so far. */
  #counted(usage: unknown): AgentEvent[] {
    const used = usedBy(usage);
    this.#used = addTokens(this.#used, used.tokens);
    this.#cost += used.cost;
    const counted = usageCount({
      tokens: this.#used,
      ...(this.#cost > 0 ? { cost: { amount: this.#cost, unit: COST_UNIT } } : {}),
    });
    return counted === undefined
      ? []
      : [{ type: "usage", turnId: this.#turnId, of: "turn", count: counted }];
  }

  #tool(event: Readonly<Record<string, unknown>>): AgentEvent[] {
    const callId = text(event.toolCallId);
    if (callId === undefined || callId === "") return [];
    const turnId = this.#turnId;
    const known = this.#tools.get(callId);
    if (event.type === "tool_execution_start") {
      if (known !== undefined) return [];
      const name = text(event.toolName) ?? "tool";
      const parent = text(event.parentToolCallId);
      const item: WorkItemEvent = {
        type: "work_item",
        turnId,
        id: piToolItemId(turnId, callId),
        status: "running",
        ...describePiTool(name, event.args),
        ...(event.args === undefined ? {} : { input: event.args }),
        ...(parent ? { within: piToolItemId(turnId, parent) } : {}),
      };
      this.#tools.set(callId, item);
      this.ran += 1;
      return [...this.#closeAll(), item];
    }
    // An end of a call never announced still shows, under what it says of itself.
    const begun =
      known ??
      ({
        type: "work_item",
        turnId,
        id: piToolItemId(turnId, callId),
        status: "running",
        ...describePiTool(text(event.toolName) ?? "tool", event.args),
      } satisfies WorkItemEvent);
    if (begun.status !== "running") return [];
    const failed = event.isError === true;
    const ended: WorkItemEvent = {
      ...begun,
      status: failed ? "failed" : "completed",
      // The changes of a call that failed were not made.
      ...(failed && begun.changes
        ? { changes: begun.changes.map((change) => ({ ...change, applied: false as const })) }
        : {}),
    };
    this.#tools.set(callId, ended);
    if (known === undefined) this.ran += 1;
    return [ended];
  }

  #compactionStarted(): AgentEvent[] {
    if (this.#compaction?.status === "running") return [];
    this.#compaction = {
      type: "work_item",
      turnId: this.#turnId,
      id: `${this.#turnId}:compaction:${++this.#compactions}`,
      kind: "other",
      status: "running",
      title: "Compacting the conversation",
    };
    return [...this.#closeAll(), this.#compaction];
  }

  /** The end of a compaction: its card, and what its summary's model call used. */
  #compactionEnded(event: Readonly<Record<string, unknown>>): AgentEvent[] {
    const running = this.#compaction;
    if (running?.status !== "running") return [];
    const failed = event.aborted === true || text(event.errorMessage) !== undefined;
    this.#compaction = { ...running, status: failed ? "failed" : "completed" };
    const usage = isRecord(event.result) ? event.result.usage : undefined;
    return [this.#compaction, ...(isRecord(usage) ? this.#counted(usage) : [])];
  }
}

// The SDK's messages within a turn, as events: text as it streams and when it is whole, and tool
// uses with their results as work items. A message event's id is the model's message id and the
// text block's place in it, which the streamed pieces and the whole message share.

import type {
  SDKAPIRetryMessage,
  SDKMessage,
  SDKRateLimitInfo,
  SDKResultMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type {
  AgentEvent,
  ChangedFile,
  LimitWindow,
  TryingAgain,
  TurnFailure,
  WorkItemEvent,
  WorkItemKind,
} from "../adapter.ts";
import { isoFromSeconds } from "../codex/failure.ts";
import { startedTaskOf } from "../engine-tools.ts";
import type { Blocked } from "../rules.ts";
import { resultText } from "../text.ts";
import type { Secrets } from "../codex/scrub.ts";

/** The tool whose call is a question to the person; it is shown as a request, not a work item. */
export const ASK_TOOL = "AskUserQuestion";

export class Translator {
  readonly #secrets: Secrets;
  /** The model's message being streamed now. */
  #streaming: string | null = null;
  readonly #streamed = new Map<string, string>();
  /** What has shown of each streaming text so far. */
  readonly #shown = new Map<string, string>();
  /** Content blocks of each model message seen whole so far. */
  readonly #blocks = new Map<string, number>();
  readonly #tools = new Map<string, WorkItemEvent>();
  /** How the engine's own tools are named, `mcp__‹server›__`; undefined without its server. */
  readonly #engineTools: string | undefined;
  /** The calls in `#tools` of the engine's own tools. */
  readonly #engineCalls = new Set<string>();
  /** What the bot's rules refused of a call, and by which rule, by its id; taken once. */
  readonly #blocked: (toolUseId: string) => Blocked | undefined;
  /** The error kind of the last failed request to the model, as Claude Code reported it. */
  lastError: string | undefined;

  constructor(
    secrets: Secrets,
    engineServer?: string,
    blocked: (toolUseId: string) => Blocked | undefined = () => undefined,
  ) {
    this.#secrets = secrets;
    this.#engineTools = engineServer === undefined ? undefined : `mcp__${engineServer}__`;
    this.#blocked = blocked;
  }

  /** Whether the call `id` shows as under way. */
  underWay(id: string): boolean {
    return this.#tools.has(id);
  }

  /** Whether a call the turn itself made is under way, so that its model isn't asked meanwhile. */
  ownCallRuns(turnId: string): boolean {
    return [...this.#tools.values()].some(
      (item) => item.turnId === turnId && item.within === undefined,
    );
  }

  events(message: SDKMessage, turnId: string): AgentEvent[] {
    if (message.type === "stream_event") {
      if (message.parent_tool_use_id !== null) return [];
      const event = message.event;
      if (event.type === "message_start") this.#streaming = event.message.id;
      if (event.type !== "content_block_delta" || event.delta.type !== "text_delta") return [];
      if (this.#streaming === null) return [];
      const id = `${this.#streaming}:${event.index}`;
      const raw = (this.#streamed.get(id) ?? "") + event.delta.text;
      this.#streamed.set(id, raw);
      const text = this.#secrets.streamedFor(id, raw);
      if (text === "" || text === this.#shown.get(id)) return [];
      this.#shown.set(id, text);
      return [{ type: "message", turnId, id, text, streaming: true }];
    }
    if (message.type === "assistant") {
      if (message.error !== undefined) {
        // Claude Code's own line about a failed request; the turn's ending reports it.
        this.lastError = message.error;
        return [];
      }
      const { id: messageId, content } = message.message;
      const first = this.#blocks.get(messageId) ?? 0;
      this.#blocks.set(messageId, first + content.length);
      const events: AgentEvent[] = [];
      content.forEach((block, offset) => {
        const id = `${messageId}:${first + offset}`;
        if (block.type === "text" && message.parent_tool_use_id === null) {
          this.#streamed.delete(id);
          this.#shown.delete(id);
          this.#secrets.endStream(id);
          events.push({
            type: "message",
            turnId,
            id,
            text: block.text,
            streaming: false,
            responseId: messageId,
          });
        } else if (block.type === "thinking" || block.type === "redacted_thinking") {
          const detail = block.type === "thinking" ? block.thinking.trim() : "";
          const item = {
            type: "work_item",
            turnId,
            id,
            kind: "thinking",
            title: "Thinking",
          } as const;
          events.push({ ...item, status: "completed", ...(detail ? { detail } : {}) });
        } else if (block.type === "tool_use" && block.name !== ASK_TOOL) {
          const item: WorkItemEvent = {
            type: "work_item",
            turnId,
            id: block.id,
            status: "running",
            ...describeTool(block.name, block.input),
            ...(message.parent_tool_use_id !== null && { within: message.parent_tool_use_id }),
            input: block.input,
          };
          this.#tools.set(block.id, item);
          // The engine's own server only: a tool name holds no `__` after its server's prefix, so
          // another server whose name starts the same (`clawtrate__x`) is not taken for it.
          const tool =
            this.#engineTools !== undefined && block.name.startsWith(this.#engineTools)
              ? block.name.slice(this.#engineTools.length)
              : undefined;
          if (tool !== undefined && tool !== "" && !tool.includes("__")) {
            this.#engineCalls.add(block.id);
          }
          events.push(item);
        }
      });
      return events;
    }
    if (message.type === "user" && Array.isArray(message.message.content)) {
      const events: AgentEvent[] = [];
      const results = message.message.content.flatMap((block) =>
        block.type === "tool_result" ? [block] : [],
      );
      // The tool's own output names one call's result; a message with more names none of them.
      const output = results.length === 1 ? message.tool_use_result : undefined;
      for (const block of results) {
        const item = this.#tools.get(block.tool_use_id);
        if (!item) continue;
        this.#tools.delete(block.tool_use_id);
        const engine = this.#engineCalls.delete(block.tool_use_id);
        if (!block.is_error) {
          // Only the engine's own server names a task it started, on that call's own result.
          const started = engine ? startedTaskOf(resultLinks(output)) : undefined;
          const done = completed(item, output);
          events.push(started === undefined ? done : { ...done, startedTaskId: started });
        } else {
          const failed = { ...item, status: "failed", detail: resultText(block.content) } as const;
          const changed = item.changes ? { ...failed, changes: notApplied(item.changes) } : failed;
          const blocked = this.#blocked(block.tool_use_id);
          events.push(blocked === undefined ? changed : { ...changed, blocked });
        }
      }
      return events;
    }
    return [];
  }
}

/** The files a call named, none of whose changes happened. */
const notApplied = (changes: readonly ChangedFile[]): ChangedFile[] =>
  changes.map((change) => ({ ...change, applied: false }));

/**
 * A tool call that ended well, with what it did to its file: a write says whether it made the file;
 * an edit held for review changed nothing.
 */
function completed(item: WorkItemEvent, output: unknown): WorkItemEvent {
  const done = { ...item, status: "completed" } as const;
  if (item.changes === undefined) return done;
  const said = (key: string) =>
    typeof output === "object" && output !== null ? Reflect.get(output, key) : undefined;
  if (said("staged") === true) return { ...done, changes: notApplied(item.changes) };
  if (said("type") !== "create") return done;
  return { ...done, changes: item.changes.map((change) => ({ ...change, kind: "made" })) };
}

/**
 * The links an MCP call's result holds, as Claude Code gives its output: its `resourceLinks`, else
 * its content blocks, whole or as `content`.
 */
function resultLinks(output: unknown): unknown {
  if (Array.isArray(output) || typeof output !== "object" || output === null) return output;
  const { resourceLinks, content } = output as Record<string, unknown>;
  return resourceLinks ?? content;
}

function describeTool(
  name: string,
  input: unknown,
): {
  kind: WorkItemKind;
  title: string;
  detail?: string;
  changes?: ChangedFile[];
  reads?: string[];
} {
  const field = (key: string) => {
    const value = typeof input === "object" && input !== null ? Reflect.get(input, key) : null;
    return typeof value === "string" && value !== "" ? value : undefined;
  };
  const titled = (kind: WorkItemKind, title: string | undefined) => ({
    kind,
    title: title ?? name,
  });
  switch (name) {
    case "Bash":
      return titled("command", field("command"));
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit": {
      const path = field(name === "NotebookEdit" ? "notebook_path" : "file_path");
      const changes = path === undefined ? [] : [{ path, kind: "changed" as const }];
      return { ...titled("file_change", path), changes };
    }
    case "Grep":
    case "Glob": {
      // A search of files, not the web's: its pattern is its detail, as a read's file is.
      const pattern = field("pattern");
      return { kind: "tool_call", title: name, ...(pattern ? { detail: pattern } : {}) };
    }
    case "WebSearch":
      return titled("search", field("query"));
    case "Read": {
      const path = field("file_path");
      return { ...titled("tool_call", name), ...(path ? { detail: path, reads: [path] } : {}) };
    }
    default: {
      const detail = field("file_path") ?? field("url") ?? field("description");
      return { kind: "tool_call", title: name, ...(detail ? { detail } : {}) };
    }
  }
}

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/**
 * The window a rate limit event tells of, with what it gave: none when it names no window. A value
 * that is null, missing or not a number is left out. Claude Code gives the share used from 0 to 1.
 */
export function limitWindow(info: SDKRateLimitInfo): LimitWindow | undefined {
  // Read as the program may send it, whatever the SDK's types say.
  const { rateLimitType: id, utilization, resetsAt } = info as unknown as Record<string, unknown>;
  if (typeof id !== "string" || id === "") return undefined;
  const reset = isoFromSeconds(resetsAt);
  return {
    id,
    ...(finite(utilization) ? { usedPercent: Math.round(utilization * 10_000) / 100 } : {}),
    ...(reset === undefined ? {} : { resetsAt: reset }),
  };
}

/**
 * A retry of Claude Code's own as the engine may say it: its two numbers and one of the engine's
 * words, nothing else of the frame. Undefined for numbers that say no attempt. With no status there
 * was no answer at all.
 */
export function tryingAgain(message: SDKAPIRetryMessage): TryingAgain | undefined {
  const { attempt, max_retries: of, error, error_status: status } = message;
  if (!Number.isSafeInteger(attempt) || !Number.isSafeInteger(of) || attempt < 1 || attempt > of)
    return undefined;
  if (status === 429 || error === "rate_limit") return { attempt, of, reason: "rate_limit" };
  if (status === 529 || error === "overloaded") return { attempt, of, reason: "busy" };
  return status === null ? { attempt, of, reason: "connection" } : { attempt, of };
}

/**
 * Why a turn's result failed it. `limit` is what the turn itself was told of the plan's limit; with
 * none, too many requests go by the one told `before` it, which never fails a turn by itself.
 */
export function failureOf(
  result: SDKResultMessage,
  lastError: string | undefined,
  limit: SDKRateLimitInfo | undefined,
  before?: SDKRateLimitInfo,
): TurnFailure {
  const text = result.subtype === "success" ? result.result : result.errors.join("\n");
  const message = text.trim() === "" ? {} : { message: text };
  const status = result.subtype === "success" ? result.api_error_status : undefined;
  if (status === 529 || lastError === "overloaded") return { kind: "busy", ...message };
  const tooMany = status === 429 || lastError === "rate_limit";
  // Too many requests at once, while the plan's limit was last said to allow more.
  const last = limit ?? before;
  if (tooMany && (last?.status === "allowed" || last?.status === "allowed_warning"))
    return { kind: "busy", ...message };
  if (tooMany || limit?.status === "rejected") {
    const resetsAt = last?.status === "rejected" ? isoFromSeconds(last.resetsAt) : undefined;
    const window = last?.status === "rejected" ? limitWindow(last)?.id : undefined;
    return {
      kind: "usage_limit",
      ...((window === "seven_day_opus" || window === "seven_day_sonnet") && { choice: window }),
      ...(resetsAt === undefined ? {} : { resetsAt }),
      ...message,
    };
  }
  if (status === 401 || lastError === "authentication_failed") {
    return { kind: "not_signed_in", ...message };
  }
  if (lastError === "model_not_found") return { kind: "model_refused", ...message };
  return { kind: "other", ...message };
}

/**
 * The client uuids a frame says it answers: the user messages a turn has consumed so far
 * (`user_message_uuids`, else `user_message_uuid`), or the message a `command_lifecycle` frame
 * says has started. Claude Code stamps a turn's first frame of each kind and its result; frames
 * without a stamp belong to whatever the last stamp named. Older Claude Codes stamp nothing.
 */
export function stampOf(message: SDKMessage): string[] {
  const frame = message as unknown as Record<string, unknown>;
  if (frame.type === "command_lifecycle") {
    const started = frame.state === "started" && typeof frame.command_uuid === "string";
    return started ? [frame.command_uuid as string] : [];
  }
  if (frame.parent_tool_use_id) return [];
  const listed = frame.user_message_uuids;
  if (Array.isArray(listed)) return listed.filter((uuid) => typeof uuid === "string");
  return typeof frame.user_message_uuid === "string" ? [frame.user_message_uuid] : [];
}

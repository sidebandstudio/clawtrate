// A stand-in for the Agent SDK's `query`, driven by a replay player instead of Claude Code. What
// the adapter hands the SDK becomes the recording's outbound frames, and its inbound frames become
// what the SDK gives back:
// - out `query.open` {options}: the query's options as JSON, a callback as "<function>" and a
//   header's value as "<hidden>". Tool servers are in it: with `initialize` delivery they reach
//   Claude Code in its start request, before any prompt.
// - out `prompt.offer` {message}: each user message the adapter pushes
// - out `query.interrupt` {cancelQueued?}; in `interrupt.receipt` {still_queued, cancelled?}: the
//   interrupt's answer. A Claude Code that sends none (an older one) answers nothing.
// - out `query.cancel_message` {uuid}; in `cancel.result` {cancelled}
// - out `query.set_model` {model?}: `setModel`, with no model for Claude Code's default
// - out `query.flag_settings` {settings}: `applyFlagSettings`
// - out `query.supported_models`; in `supported.models` {models}: `supportedModels`; none answered
//   rejects
// - in `initialize.result` {commands, ...}: what `initializationResult` gives, the answer to the
//   start request the query sent when it opened, so asking for it sends nothing; none answered
//   rejects
// - in `permission.request` {toolName, input, options}: Claude Code calls `canUseTool`, once the
//   messages before it have been read; out `permission.response` {result}: what it returned
// - in `stderr` {data}: a piece of Claude Code's standard error, given to the `stderr` option
// - in any other frame: an SDK message
// - the program's exit: the query ends, throwing when the exit is an error
// What Claude Code does with queued messages after an interrupt is in the recording itself: a
// message that survives answers with frames stamped with its uuid.

import type {
  ModelInfo,
  Options,
  SDKControlInitializeResponse,
  SDKControlInterruptResponse,
  SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { AgentTransport } from "../transport.ts";
import type { Recording } from "../replay/recording.ts";
import type { QueryInput, QueryLike, RunQuery } from "./launch.ts";
import { AsyncQueue } from "./queue.ts";

export interface ClaudeReplay {
  readonly run: RunQuery;
  /** The options of each query opened, as handed to `query`. */
  readonly opened: readonly Options[];
}

interface PermissionRequest {
  readonly type: "permission.request";
  readonly toolName: string;
  readonly input: Record<string, unknown>;
  readonly options: { readonly toolUseID: string } & Record<string, unknown>;
}

type Frame = Record<string, unknown>;

export function replayClaudeQuery(transport: AgentTransport): ClaudeReplay {
  const opened: Options[] = [];

  const run = ({ prompt, options }: QueryInput): QueryLike => {
    const inbox = new AsyncQueue<Frame>();
    const aborts = new AbortController();
    const answers: {
      readonly type: string;
      readonly resolve: (frame: Frame | undefined) => void;
    }[] = [];
    let closed = false;
    const offFrame = transport.onFrame((frame) => inbox.push(frame as Frame));
    const offExit = transport.onExit((exit) => {
      // Nothing reaches a program that has exited.
      closed = true;
      stop();
      const error = new Error(`Claude Code exited: ${String(exit.error)}`);
      inbox.end(exit.status === "error" ? { error } : undefined);
    });
    const stop = () => {
      offFrame();
      offExit();
    };
    const send = (frame: unknown) => {
      if (!closed) transport.send(frame);
    };
    const awaitAnswer = (type: string) =>
      new Promise<Frame | undefined>((resolve) => answers.push({ type, resolve }));

    opened.push(options);
    send({ type: "query.open", options: JSON.parse(JSON.stringify(options, shown)) });
    void (async () => {
      for await (const message of prompt) send({ type: "prompt.offer", message });
    })().catch(() => {});

    const answer = async (request: PermissionRequest) => {
      const result = await options.canUseTool!(request.toolName, request.input, {
        ...request.options,
        signal: aborts.signal,
        requestId: request.options.toolUseID,
      });
      send({ type: "permission.response", result });
    };

    async function* messages(): AsyncGenerator<SDKMessage> {
      try {
        for await (const frame of inbox) {
          const waiting = answers.findIndex((entry) => entry.type === frame.type);
          if (waiting >= 0) answers.splice(waiting, 1)[0]!.resolve(frame);
          else if (frame.type === "permission.request") {
            void answer(frame as unknown as PermissionRequest).catch(() => {});
          } else if (frame.type === "stderr") options.stderr?.(String(frame.data));
          else yield frame as unknown as SDKMessage;
        }
      } finally {
        for (const entry of answers.splice(0)) entry.resolve(undefined);
      }
    }

    const iterator = messages();
    return {
      [Symbol.asyncIterator]: () => iterator,
      interrupt: async (request) => {
        const receipt = awaitAnswer("interrupt.receipt");
        send({ type: "query.interrupt", ...(request?.cancelQueued ? { cancelQueued: true } : {}) });
        const frame = await receipt;
        if (!frame) return undefined;
        const { type: _type, ...rest } = frame;
        return rest as unknown as SDKControlInterruptResponse;
      },
      cancelAsyncMessage: async (uuid) => {
        const result = awaitAnswer("cancel.result");
        send({ type: "query.cancel_message", uuid });
        return (await result)?.cancelled === true;
      },
      setModel: async (model) => send({ type: "query.set_model", ...(model ? { model } : {}) }),
      applyFlagSettings: async (settings) => send({ type: "query.flag_settings", settings }),
      supportedModels: async () => {
        const answer = awaitAnswer("supported.models");
        send({ type: "query.supported_models" });
        const models = (await answer)?.models;
        if (!Array.isArray(models)) throw new Error("no models were reported");
        return models as ModelInfo[];
      },
      initializationResult: async () => {
        const frame = await awaitAnswer("initialize.result");
        if (!frame) throw new Error("Claude Code gave no answer to its start");
        const { type: _type, ...rest } = frame;
        return rest as unknown as SDKControlInitializeResponse;
      },
      close: () => {
        closed = true;
        aborts.abort();
        stop();
        inbox.end();
      },
    };
  };

  return { run, opened };
}

/** What a frame shows of an option: a callback by its kind, and never a header's value. */
function shown(this: unknown, key: string, value: unknown): unknown {
  if (typeof value === "function") return "<function>";
  if (key === "headers" && typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.keys(value).map((name) => [name, "<hidden>"]));
  }
  return value;
}

/** The values a test run makes that a recording holds as placeholders. */
export interface ClaudeRunValues {
  /** The `claude` the adapter found, `<claude>` in a recording. */
  readonly claude: string;
  /** The PATH the session was opened with, `<path>` in a recording. */
  readonly path: string;
}

/**
 * The player's `normalize` for a Claude recording. A recording made in this adapter's own frames
 * (its `query.open` names the executable) is compared whole, with only the run's own values
 * mapped to the recording's placeholders: every option, every uuid. A recording another client
 * made keeps a few of that client's options, so its `query.open` is compared on the ones both
 * carry (`permissionMode`, `allowDangerouslySkipPermissions`, `resume`, `model`); its client sent
 * no uuid with a prompt when its prompts have none, and called a plain interrupt.
 */
export function claudeNormalizer(
  recording: Recording,
  values: ClaudeRunValues,
): (frame: unknown) => unknown {
  const outbound = recording.entries.flatMap((entry) =>
    entry.type === "expect_outbound" ? [entry.frame as Frame] : [],
  );
  const opening = outbound.find((frame) => frame.type === "query.open");
  const ours = Object.hasOwn((opening?.options ?? {}) as object, "pathToClaudeCodeExecutable");
  if (ours) return (frame) => placed(frame, values);
  const offers = outbound.filter((frame) => frame.type === "prompt.offer");
  const promptUuids = offers.some((frame) => Object.hasOwn(frame.message as object, "uuid"));
  return (frame) => {
    if (typeof frame !== "object" || frame === null) return frame;
    const record = frame as Frame;
    if (record.type === "query.open") {
      const options = (record.options ?? {}) as Frame;
      const kept = ["permissionMode", "allowDangerouslySkipPermissions", "resume", "model"];
      return {
        type: record.type,
        options: Object.fromEntries(kept.map((key) => [key, options[key]])),
      };
    }
    if (record.type === "prompt.offer" && !promptUuids) {
      const { uuid: _uuid, ...message } = record.message as Frame;
      return { type: record.type, message };
    }
    if (record.type === "query.interrupt") return { type: record.type };
    return frame;
  };
}

function placed(value: unknown, values: ClaudeRunValues): unknown {
  if (value === values.claude) return "<claude>";
  if (value === values.path) return "<path>";
  if (Array.isArray(value)) return value.map((item) => placed(item, values));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, placed(v, values)]));
  }
  return value;
}

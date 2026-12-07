// A stand-in for the Agent SDK's `query`, driven by a replay player instead of Claude Code. What
// the adapter hands the SDK becomes the recording's outbound frames, and its inbound frames become
// the SDK's messages:
// - out `query.open` {options}: the query's options as JSON (so without the callback)
// - out `prompt.offer` {message}: each user message the adapter pushes
// - out `query.interrupt`
// - in `permission.request` {toolName, input, options}: Claude Code calls `canUseTool`, once the
//   messages before it have been read
// - out `permission.response` {result}: what `canUseTool` returned
// - in any other frame: an SDK message
// - the program's exit: the query ends, throwing when the exit is an error
// No recording has a frame for `setMcpServers`: its calls are kept for the test to read.

import type { McpServerConfig, Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentTransport } from "../transport.ts";
import type { QueryInput, QueryLike, RunQuery } from "./launch.ts";
import { AsyncQueue } from "./queue.ts";

export interface ClaudeReplay {
  readonly run: RunQuery;
  /** The options of each query opened, as handed to `query`. */
  readonly opened: readonly Options[];
  /** The servers of each `setMcpServers` call. */
  readonly toolServers: readonly Record<string, McpServerConfig>[];
}

export interface ClaudeReplayOptions {
  /** Servers `setMcpServers` reports it could not connect to. */
  readonly unreachable?: readonly string[];
}

interface PermissionRequest {
  readonly type: "permission.request";
  readonly toolName: string;
  readonly input: Record<string, unknown>;
  readonly options: { readonly toolUseID: string } & Record<string, unknown>;
}

export function replayClaudeQuery(
  transport: AgentTransport,
  replayOptions: ClaudeReplayOptions = {},
): ClaudeReplay {
  const opened: Options[] = [];
  const toolServers: Record<string, McpServerConfig>[] = [];
  const unreachable = new Set(replayOptions.unreachable ?? []);

  const run = ({ prompt, options }: QueryInput): QueryLike => {
    const inbox = new AsyncQueue<unknown>();
    const aborts = new AbortController();
    let closed = false;
    const offFrame = transport.onFrame((frame) => inbox.push(frame));
    const offExit = transport.onExit((exit) => {
      // Nothing reaches a program that has exited.
      closed = true;
      stop();
      inbox.end(
        exit.status === "error"
          ? { error: new Error(`Claude Code exited: ${String(exit.error)}`) }
          : undefined,
      );
    });
    const stop = () => {
      offFrame();
      offExit();
    };
    const send = (frame: unknown) => {
      if (!closed) transport.send(frame);
    };

    opened.push(options);
    send({ type: "query.open", options: JSON.parse(JSON.stringify(options)) });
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
      for await (const frame of inbox) {
        if (isPermissionRequest(frame)) void answer(frame).catch(() => {});
        else yield frame as SDKMessage;
      }
    }

    const iterator = messages();
    return {
      [Symbol.asyncIterator]: () => iterator,
      interrupt: async () => send({ type: "query.interrupt" }),
      initializationResult: async () => ({}),
      setMcpServers: async (servers) => {
        toolServers.push(servers);
        const names = Object.keys(servers);
        return {
          added: names.filter((name) => !unreachable.has(name)),
          removed: [],
          errors: Object.fromEntries(
            names.filter((name) => unreachable.has(name)).map((name) => [name, "unreachable"]),
          ),
        };
      },
      close: () => {
        closed = true;
        aborts.abort();
        stop();
        inbox.end();
      },
    };
  };

  return { run, opened, toolServers };
}

function isPermissionRequest(frame: unknown): frame is PermissionRequest {
  return (
    typeof frame === "object" &&
    frame !== null &&
    Reflect.get(frame, "type") === "permission.request"
  );
}

/**
 * Compares a recording's frames with this adapter's, for a player's `normalize`. A recorded
 * `query.open` keeps a few of its recorder's options, and the two are compared on the ones both
 * carry: `permissionMode`, `allowDangerouslySkipPermissions`, `resume` and `model`. Dropped from
 * the recording: its recorder's tool preset (`tools`, Claude Code's default, which this adapter
 * leaves alone), thinking display (`settings`) and the id it chose for a new conversation
 * (`sessionId`; this adapter lets Claude Code choose). Dropped from this adapter's: what the
 * recording leaves out (the executable, folder, environment, appended instructions, setting
 * sources and partial messages). A user message's `uuid` is an id its recorder made.
 */
export function normalizeClaudeFrame(frame: unknown): unknown {
  if (typeof frame !== "object" || frame === null) return frame;
  const record = frame as Record<string, unknown>;
  if (record.type === "query.open") {
    const options = (record.options ?? {}) as Record<string, unknown>;
    const kept = ["permissionMode", "allowDangerouslySkipPermissions", "resume", "model"];
    return {
      type: "query.open",
      options: Object.fromEntries(kept.map((key) => [key, options[key]])),
    };
  }
  if (record.type === "prompt.offer") {
    const { uuid: _uuid, ...message } = record.message as Record<string, unknown>;
    return { type: "prompt.offer", message };
  }
  return frame;
}

// Plays the Codex recordings against the Codex adapter.

import {
  CodexAdapter,
  playRecording,
  type AgentEvent,
  type AgentSession,
  type AgentTransport,
  type Clock,
  type OpenSessionInput,
  type Recording,
  type RecordingEntry,
  type ReplayOptions,
  type StartProgram,
} from "../../src/index.ts";
import { HOOK_SERVER_NAME } from "../../src/codex/hook-server.ts";
import { type Mark, markFor, marked, shellLine, shellWords } from "../../src/codex/command-mark.ts";
import type { CodexLaunch } from "../../src/codex/launch.ts";
import { loadRecording } from "../recordings.ts";

/** What the recording's client asked that this one rightly does not. */
const NOT_OURS = new Set(["config/read", "thread/name/set"]);

/**
 * The recording as this client takes part in it. The recorded client read Codex's configuration
 * before each conversation and turn (`config/read`, to find the person's own tool servers) and
 * named its conversations (`thread/name/set`); this one reads it once, later (`answeringConfig`),
 * and names none. Those exchanges, their
 * answers and the rename notice are left out, and the requests that remain are numbered as this
 * client numbers them, from 1 again in each new process. Nothing else in the recording changes.
 */
export function forOurClient(recording: Recording): Recording {
  const dropped = new Set<unknown>();
  const renumbered = new Map<unknown, number>();
  let next = 1;
  const entries: RecordingEntry[] = [];
  for (const entry of recording.entries) {
    if (entry.type === "runtime_exit") {
      [dropped, renumbered].forEach((ids) => ids.clear());
      next = 1;
      entries.push(entry);
      continue;
    }
    const frame = entry.frame as { id?: unknown; method?: unknown };
    if (entry.type === "expect_outbound" && typeof frame.method === "string" && "id" in frame) {
      if (NOT_OURS.has(frame.method)) dropped.add(frame.id);
      else {
        renumbered.set(frame.id, next);
        entries.push({ ...entry, frame: { ...frame, id: next++ } });
      }
      continue;
    }
    if (entry.type === "emit_inbound" && frame.method === undefined && "id" in frame) {
      const id = renumbered.get(frame.id);
      if (!dropped.has(frame.id)) {
        entries.push(id === undefined ? entry : { ...entry, frame: { ...frame, id } });
      }
      continue;
    }
    if (entry.type === "emit_inbound" && frame.method === "thread/name/updated") continue;
    entries.push(entry);
  }
  return { ...recording, entries };
}

/**
 * Applied to the recorded and the sent frame alike before they are compared. Only these fields
 * are dropped, and the test "builds the fields the comparison leaves out" checks each one as this
 * client sends it:
 * - `initialize`: `clientInfo.version` (this app's version); `capabilities.extensions` (the recorded
 *   client showed MCP app pages, which this one does not); `capabilities.requestAttestation`
 *   (required by the protocol at rust-v0.171.0, absent from the 0.156.1 recordings).
 * - `turn/start`: `collaborationMode` when it is Codex's default mode, which is what Codex uses
 *   when none is sent (the field is not in the protocol at rust-v0.171.0). Plan mode is never
 *   dropped here. `serviceTier` when it is standard speed, which this client says on every turn
 *   and the recorded client never did.
 * - `turn/steer`: `clientUserMessageId` (an id the recorded client made for its own messages).
 * - Text input: `text_elements` (required at rust-v0.171.0, absent from the 0.156.1 recordings).
 * - `thread/start` and `thread/resume`: `developerInstructions` (the recordings had none; the
 *   tests check what is sent separately).
 */
export function normalize(frame: unknown): unknown {
  const copy = structuredClone(frame) as { method?: string; params?: Record<string, unknown> };
  const params = copy.params as Record<string, Record<string, unknown>> | undefined;
  if (!params) return copy;
  if (copy.method === "initialize") {
    delete params.clientInfo!.version;
    delete params.capabilities!.extensions;
    delete params.capabilities!.requestAttestation;
  }
  if (copy.method === "turn/start" && params.collaborationMode?.mode === "default") {
    delete params.collaborationMode;
  }
  if (copy.method === "turn/start" && (params.serviceTier as unknown) === "default") {
    delete params.serviceTier;
  }
  if (copy.method === "turn/steer") delete params.clientUserMessageId;
  if (copy.method === "thread/start" || copy.method === "thread/resume") {
    delete params.developerInstructions;
  }
  const input = params.input as unknown as Record<string, unknown>[] | undefined;
  for (const item of input ?? []) delete item.text_elements;
  return copy;
}

/** The events a session gave, and a way to wait for one. */
export class Events {
  readonly list: AgentEvent[] = [];
  readonly #waiting: { match(event: AgentEvent): boolean; found(event: AgentEvent): void }[] = [];

  record(session: AgentSession): AgentSession {
    session.subscribe((event) => {
      this.list.push(event);
      for (const waiter of [...this.#waiting]) {
        if (!waiter.match(event)) continue;
        this.#waiting.splice(this.#waiting.indexOf(waiter), 1);
        waiter.found(event);
      }
    });
    return session;
  }

  until(match: (event: AgentEvent) => boolean): Promise<AgentEvent> {
    const seen = this.list.find(match);
    if (seen) return Promise.resolve(seen);
    return new Promise((found) => this.#waiting.push({ match, found }));
  }

  of<Type extends AgentEvent["type"]>(type: Type): Extract<AgentEvent, { type: Type }>[] {
    return this.list.filter((event) => event.type === type) as Extract<
      AgentEvent,
      { type: Type }
    >[];
  }
}

export const ended = (event: AgentEvent) => event.type === "turn_ended";
export const closed = (event: AgentEvent) => event.type === "session" && event.status === "closed";

/** A recording played against the adapter, with what the adapter sent and how it started Codex. */
/** A clock whose waits end only when the test says so: no deadline passes unless a test lets it. */
export function heldClock() {
  let waiting: { ms: number; wake: () => void }[] = [];
  const clock: Clock = {
    sleep: (ms) => new Promise<void>((wake) => waiting.push({ ms, wake })),
  };
  /** Ends the waits of `ms`, or every one. */
  const pass = (ms?: number) => {
    const over = waiting.filter((each) => ms === undefined || each.ms === ms);
    waiting = waiting.filter((each) => !over.includes(each));
    over.forEach(({ wake }) => wake());
  };
  /** Whether somebody waits for `ms`. */
  const waits = (ms: number) => waiting.some((each) => each.ms === ms);
  return { clock, pass, passAll: () => pass(), waits };
}

/** The word the lines of a replayed bot that asks are marked with. */
export const MARK_WORD = "clawtrate-0f1e2d3c";
export const MARK: Mark = markFor(MARK_WORD, "darwin", {});

/** A command as Codex names it once our hook has been asked about it. */
export function heldCommand(command: string, mark: Mark = MARK): string {
  const words = shellWords(command) ?? [command];
  const line = marked(words.at(-1)!, mark);
  return typeof line === "string" ? shellLine([...words.slice(0, -1), line]) : command;
}

/** Our hook before a command, as Codex lists it once it is trusted. */
export const OUR_HOOK = {
  key: "/<session-flags>/config.toml:pre_tool_use:0:0",
  eventName: "preToolUse",
  handlerType: "mcpTool",
  server: HOOK_SERVER_NAME,
  tool: "hold_command",
  matcher: "^Bash$",
  source: "sessionFlags",
  enabled: true,
  isManaged: false,
  currentHash: "sha256:ours",
  trustStatus: "trusted",
};

/** The one before a tool of a tool server, and the one on Codex's own questions. */
export const OUR_CHECK = {
  ...OUR_HOOK,
  key: "/<session-flags>/config.toml:pre_tool_use:1:0",
  tool: "check_tool",
  matcher: "^mcp__",
  currentHash: "sha256:our-check",
};
export const OUR_ANSWER = {
  ...OUR_HOOK,
  key: "/<session-flags>/config.toml:permission_request:0:0",
  eventName: "permissionRequest",
  tool: "ask_first",
  matcher: null,
  currentHash: "sha256:our-answer",
};

/** What a Codex that asks says instead of what an earlier one said in the recording. */
function asAsking(frame: unknown): unknown {
  const { method, params, result } = frame as {
    method?: string;
    params?: { item?: { type?: string; command: string }; command?: string };
    result?: { userAgent?: string };
  };
  if (typeof result?.userAgent === "string") {
    const userAgent = result.userAgent.replace(/\/\d+\.\d+\.\d+\S*/u, "/0.180.0");
    return { ...(frame as object), result: { ...result, userAgent } };
  }
  if (params?.item?.type === "commandExecution") {
    const item = { ...params.item, command: heldCommand(params.item.command) };
    return { ...(frame as object), params: { ...params, item } };
  }
  if (method === "item/commandExecution/requestApproval" && typeof params?.command === "string")
    return {
      ...(frame as object),
      params: { ...params, command: heldCommand(params.command) },
    };
  return frame;
}

/** What Codex answers when asked for a server's tools, started for the `launch`th time. */
export type SaysTools = (server: string, launch: number) => unknown;

/**
 * `transport` with each `config/read` answered here, as a person with these tool servers of their
 * own, and each question for a server's tools (`mcpServerStatus/list`), which Codex refuses unless
 * the test has `says` answer: the recordings hold none of this client's. The other requests keep the
 * recording's numbers.
 */
function answeringConfig(
  transport: AgentTransport,
  servers: readonly string[] | null | "not said",
  says?: (server: string) => unknown,
  origins?: unknown,
  asking = false,
): AgentTransport {
  const listeners = new Set<(frame: unknown) => void>();
  const ours = new Map<number, number>();
  let answered = 0;
  return {
    ...transport,
    send(frame) {
      const { id, method, params } = frame as {
        id?: number;
        method?: string;
        params?: { serverName?: string };
      };
      if (method === "mcpServerStatus/list") {
        answered += 1;
        const refused = { error: { code: -32601, message: "unknown method" } };
        void (async () => {
          const result = await says?.(params!.serverName!);
          const answer = result === undefined ? refused : { result };
          listeners.forEach((listener) => listener({ id, ...answer }));
        })();
      } else if (method === "hooks/list") {
        answered += 1;
        const result = { data: [{ cwd: "<workspace>", hooks: [OUR_HOOK, OUR_CHECK] }] };
        queueMicrotask(() => listeners.forEach((listener) => listener({ id, result })));
      } else if (method === "config/read") {
        answered += 1;
        const own = (names: readonly string[]) => Object.fromEntries(names.map((s) => [s, {}]));
        const config = servers === "not said" ? {} : { mcp_servers: own(servers ?? []) };
        const answer = servers
          ? { result: { config, origins } }
          : { error: { code: -32603, message: "failed to read configuration layers" } };
        queueMicrotask(() => listeners.forEach((listener) => listener({ id, ...answer })));
      } else if (method === undefined || id === undefined) transport.send(frame);
      else {
        ours.set(id - answered, id);
        transport.send({ ...(frame as object), id: id - answered });
      }
    },
    onFrame(listener) {
      listeners.add(listener);
      const stop = transport.onFrame((frame) => {
        const { id, method } = frame as { id?: number; method?: string };
        const mine = method === undefined && id !== undefined ? ours.get(id) : undefined;
        const told = asking ? asAsking(frame) : frame;
        listener(mine === undefined ? told : { ...(told as object), id: mine });
      });
      return () => (listeners.delete(listener), stop());
    },
  };
}

/**
 * `name`: a recording's folder, or a recording made from one in the test. `own`: the person's own
 * tool servers, null when Codex refuses, "not said" when its answer has none. `startProgram` lists
 * them, for a bot with a rule about one. `origins`: where Codex says each setting comes from. `says`: what Codex answers of a server's tools, by how many
 * times it was started; each start then plays the recording from its first line. `lingers`: a program
 * asked to stop ends only at `endAll`.
 */
export function playCodex(
  name: string | Recording,
  options: Omit<ReplayOptions, "clock"> = {},
  clock: Clock = heldClock().clock,
  {
    own = [],
    origins,
    startProgram,
    says,
    lingers = false,
  }: {
    own?: readonly string[] | null | "not said";
    origins?: unknown;
    startProgram?: StartProgram;
    says?: SaysTools;
    lingers?: boolean;
  } = {},
) {
  const loaded = typeof name === "string" ? loadRecording(`${name}/codex_transcript.ndjson`) : name;
  const recording = forOurClient(loaded);
  const playing = () => playRecording(recording, { normalize, ...options });
  let player = playing();
  const sent: { method?: string; params?: Record<string, unknown> }[] = [];
  const launches: CodexLaunch[] = [];
  let stops = 0;
  const ending: (() => void)[] = [];
  const endAll = () => ending.splice(0).forEach((end) => end());
  const adapter = new CodexAdapter({
    version: "1.2.3",
    clock,
    markWord: () => MARK_WORD,
    ...(startProgram && { startProgram }),
    start(launch) {
      launches.push(launch);
      if (says && launches.length > 1) player = playing();
      const plays = player;
      const stopped = Promise.withResolvers<void>();
      const transport: AgentTransport = {
        ...plays.transport,
        onExit(listener) {
          let listening = true;
          const off = plays.transport.onExit(listener);
          void stopped.promise.then(() => listening && listener({ status: "cancelled" }));
          return () => {
            listening = false;
            off();
          };
        },
        send(frame: unknown) {
          sent.push(frame as (typeof sent)[number]);
          plays.transport.send(frame);
        },
      };
      return {
        transport: answeringConfig(
          transport,
          own,
          says && ((name) => says(name, launches.length)),
          origins,
          launch.args.some((arg) => arg.startsWith("hooks.PreToolUse=")),
        ),
        stop() {
          stops++;
          ending.push(stopped.resolve);
          if (!lingers) endAll();
        },
      };
    },
  });
  const events = new Events();
  const open = async (input: Partial<OpenSessionInput> = {}) =>
    events.record(
      await adapter.openSession({
        cwd: "<workspace>",
        instructions: "",
        env: {},
        model: String(recording.metadata?.model),
        ...input,
      }),
    );
  return {
    ...{ recording, sent, launches, stops: () => stops, endAll, events, open },
    /** The one the last start plays. */
    get player() {
      return player;
    },
  };
}

/** The text of the recording's turn/start (or turn/steer) at that position, as the person typed it. */
export function recordedText(recording: Recording, method: string, occurrence = 1): string {
  const frames = recording.entries
    .filter((entry) => entry.type === "expect_outbound")
    .map((entry) => entry.frame as { method?: string; params?: { input?: { text: string }[] } })
    .filter((frame) => frame.method === method);
  return frames[occurrence - 1]!.params!.input![0]!.text;
}

/** Every message, work item and request of a turn is closed by the time that turn ends. */
export function openAtTurnEnd(events: readonly AgentEvent[]): string[] {
  const last = new Map<string, AgentEvent>();
  const open: string[] = [];
  for (const event of events) {
    if (event.type === "message" || event.type === "work_item" || event.type === "request") {
      last.set(`${event.turnId} ${event.type} ${event.id}`, event);
    }
    if (event.type !== "turn_ended") continue;
    for (const [key, item] of last) {
      if (!key.startsWith(`${event.turnId} `)) continue;
      const stillOpen =
        (item.type === "message" && item.streaming) ||
        (item.type === "work_item" && item.status === "running") ||
        (item.type === "request" && item.status === "open");
      if (stillOpen) open.push(key);
    }
  }
  return open;
}

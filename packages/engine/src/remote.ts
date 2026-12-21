// The home's side of a turn on a machine bots work on (`docs/design/machines.md` §2). The runner
// opens a session with `adapter`, as with any agent; each call goes to the machine over its socket,
// and what the machine's program reports comes back as the session's events. Nothing sent there
// names a folder, an environment, a program home, a subscription's sign-in or a token: the machine
// runs its own program with its own sign-in (`work.ts`). The engine's tools reach this engine back
// through `tool` frames, which this side answers with the session's token, kept here.
import { randomUUID } from "node:crypto";
import { ENGINE_PROOF_MAX_CHARS, TOOLS_MAX } from "@clawtrate/agents";
import type {
  AgentAdapter,
  AgentCapabilities,
  AgentEvent,
  AgentSession,
  OpenSessionInput,
  PermissionMode,
  SessionEvent,
  ToolServer,
} from "@clawtrate/agents";
import { MAX_TOOL_REQUEST_BYTES } from "./tools/server.ts";
import type { Payload } from "./types.ts";

/** A machine's socket, as the server holds it: what it says, and its end. */
export interface MachineLink {
  receive(body: Payload): void;
  close(): void;
}

/** What one remote session is opened for: the bot, its agent, and the turn's subscription. */
export interface RemoteFor {
  readonly botId: string;
  readonly agent: string;
  readonly subscription: string;
}

export interface MachineHub {
  /** The server's: a machine's session said hello on a socket, which `send` writes to. */
  link(machineId: string, send: (body: Payload) => void): MachineLink;
  /** The runner's: the machine's agent, while the machine is linked; undefined while it isn't. */
  adapter(machineId: string, asked: RemoteFor): AgentAdapter | undefined;
  linked(machineId: string): boolean;
}

/** Why a turn with files doesn't run on a machine (#2531 copies them there). */
export const NO_FILES_THERE = "Files can't go with a message to a bot on another machine yet.";
/** Why a call there ended without its answer. */
export const MACHINE_GONE = "The machine this bot works on disconnected.";

const NO_CAPABILITIES: AgentCapabilities = {
  canSteer: false,
  canResumeAfterRestart: false,
  permissionModes: [],
  hasSpeedOption: false,
};
const MODES: readonly PermissionMode[] = ["read-only", "ask", "auto-edit", "full-access"];
/** The headers of a tool request that reach this engine's endpoint; its own token is added here. */
const TOOL_HEADERS = ["content-type", "accept", "mcp-protocol-version"] as const;
/** A session holds at most this many of the machine's tickets not yet used; the oldest go. */
const TICKETS_WAITING = 64;
/** At most this many events wait for a session's first listener. */
const UNHEARD_EVENTS = 64;
/** An id or a name a machine reports is at most this long, and a line or a description this. */
export const NAME_CHARS = 256;
export const LINE_CHARS = 4096;
/** At most this many commands in one list. */
const MOST_COMMANDS = 512;
/**
 * The record keeps what each of these says, whether a turn runs or not: a machine's link is heard
 * on at most this many of them a minute.
 */
const OUTSIDE_A_TURN = new Set(["commands", "tools", "notice", "limits"]);
export const OUTSIDE_A_TURN_A_MINUTE = 30;

const FAILURES = new Set([
  "usage_limit",
  "not_found",
  "not_signed_in",
  "process_ended",
  "busy",
  "other",
  "auth_required",
  "model_refused",
  "no_answer",
]);
const ITEM_KINDS = new Set(["command", "file_change", "search", "tool_call", "thinking", "other"]);
const ITEM_STATUSES = new Set(["running", "completed", "failed", "interrupted"]);

type Members = Record<string, unknown>;
const isObject = (value: unknown): value is Members =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const isName = (value: unknown): value is string => isText(value) && value.length <= NAME_CHARS;
const isLine = (value: unknown): value is string => isText(value) && value.length <= LINE_CHARS;
const maybe = (value: unknown, fits: (value: unknown) => boolean): boolean =>
  value === undefined || fits(value);
const listOf = (value: unknown, fits: (each: Members) => boolean): boolean =>
  Array.isArray(value) && value.every((each) => isObject(each) && fits(each));

/** Whether a machine's event has the shape the runner reads: what doesn't is dropped. */
function fitsEvent(event: Members): boolean {
  const { turnId, id } = event;
  switch (event.type) {
    case "session":
      return (
        ["starting", "ready", "closed"].includes(event.status as string) &&
        ["agentSessionId", "startupPhase", "model", "effort", "tier"].every((key) =>
          maybe(event[key], isName),
        )
      );
    case "turn_started":
      return isText(turnId);
    case "message":
      return (
        isText(turnId) && isText(id) && isText(event.text) && typeof event.streaming === "boolean"
      );
    case "work_item":
      return (
        isText(turnId) &&
        isText(id) &&
        ITEM_KINDS.has(event.kind as string) &&
        ITEM_STATUSES.has(event.status as string) &&
        isText(event.title) &&
        maybe(event.detail, isText) &&
        maybe(event.startedTaskId, isText) &&
        maybe(event.engineReceipt, isText) &&
        maybe(
          event.blocked,
          (blocked) => isObject(blocked) && isLine(blocked.what) && isLine(blocked.rule),
        ) &&
        maybe(event.changes, (changes) =>
          listOf(
            changes,
            (change) =>
              isText(change.path) &&
              ["made", "changed", "removed"].includes(change.kind as string) &&
              maybe(change.applied, (applied) => applied === false),
          ),
        )
      );
    case "request":
      return (
        isText(turnId) &&
        isText(id) &&
        (event.kind === "question" || event.kind === "approval") &&
        isText(event.prompt) &&
        listOf(event.options, (option) => isText(option.id) && isText(option.label)) &&
        ["open", "answered", "dismissed"].includes(event.status as string)
      );
    case "turn_ended": {
      if (!isText(turnId)) return false;
      if (event.outcome === "finished" || event.outcome === "stopped") return true;
      const { failure } = event;
      return (
        event.outcome === "failed" &&
        isObject(failure) &&
        FAILURES.has(failure.kind as string) &&
        ["message", "resetsAt", "choice"].every((key) => maybe(failure[key], isText)) &&
        maybe(failure.requestLimit, (flag) => flag === true) &&
        (failure.kind !== "no_answer" || isText(failure.step))
      );
    }
    case "commands":
      return (
        listOf(
          event.commands,
          (command) =>
            isName(command.name) &&
            (command.kind === "command" || command.kind === "skill") &&
            maybe(command.description, isLine) &&
            maybe(command.hint, isLine),
        ) && (event.commands as unknown[]).length <= MOST_COMMANDS
      );
    case "tools":
      return (
        Array.isArray(event.tools) && event.tools.length <= TOOLS_MAX && event.tools.every(isName)
      );
    case "notice": {
      const { notice } = event;
      return (
        isObject(notice) &&
        ((notice.kind === "warning" && isLine(notice.text)) ||
          (notice.kind === "tool_server_failed" && isName(notice.name)) ||
          notice.kind === "engine_tools_ready")
      );
    }
    case "limits":
      // The machine's own subscription's: the runner keeps none of it here.
      return isObject(event.limits);
    default:
      return false;
  }
}

/** A machine's capabilities for one agent, as it said them; none that don't fit. */
function capabilitiesOf(value: unknown): AgentCapabilities | undefined {
  if (!isObject(value)) return undefined;
  const { canSteer, canResumeAfterRestart, permissionModes, hasSpeedOption } = value;
  const flags = [canSteer, canResumeAfterRestart, hasSpeedOption];
  if (!flags.every((flag) => typeof flag === "boolean")) return undefined;
  if (!Array.isArray(permissionModes)) return undefined;
  if (!permissionModes.every((mode) => MODES.includes(mode as PermissionMode))) return undefined;
  return value as unknown as AgentCapabilities;
}

interface Call {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

/** A session opened on the machine, as this side holds it. */
interface Remote {
  /** The turn it runs now: only a tool call for it reaches this engine. */
  turnId: string | undefined;
  readonly toolServer: ToolServer | undefined;
  /** Ends its tool calls in flight. */
  readonly calls: AbortController;
  /**
   * The machine's ticket for each call of the engine's tool its program is about to make, and this
   * engine's own ticket made for the same work item, which replaces it in the call.
   */
  readonly tickets: Map<string, string>;
  emit(event: AgentEvent): void;
}

interface Link {
  readonly send: (body: Payload) => void;
  /** What its agents can do, as the machine said once linked. */
  agents: Record<string, AgentCapabilities>;
  readonly sessions: Map<string, Remote>;
  readonly calls: Map<string, Call>;
  closed: boolean;
}

export interface MachineHubOptions {
  /**
   * The id and name now of each bot `botId` can message: a session given the engine's tools is
   * sent them for its cards, and no others.
   */
  names(botId: string): readonly { id: string; name: string }[];
}

export function createMachineHub(options: MachineHubOptions): MachineHub {
  /** Each machine's newest socket: the only one sessions open on. */
  const links = new Map<string, Link>();

  const call = (link: Link, body: Payload): Promise<unknown> =>
    new Promise((resolve, reject) => {
      if (link.closed) return reject(new Error(MACHINE_GONE));
      const id = randomUUID();
      link.calls.set(id, { resolve, reject });
      link.send({ ...body, id });
    });

  /**
   * A tool request the machine's proxy took: answered by this engine's own endpoint with the
   * session's token, only for the turn the session runs now.
   */
  const tool = async (link: Link, body: Members): Promise<void> => {
    const { id, sid, turnId, headers, body: text } = body;
    if (!isText(id)) return;
    const answer = (status: number, contentType?: string | null, said = ""): void =>
      link.send({
        kind: "tool.answer",
        id,
        status,
        ...(contentType && { contentType }),
        body: said,
      });
    const remote = isText(sid) ? link.sessions.get(sid) : undefined;
    const server = remote?.toolServer;
    if (remote === undefined || server === undefined) return answer(401);
    if (remote.turnId === undefined || turnId !== remote.turnId) return answer(403);
    if (!isText(text) || Buffer.byteLength(text) > MAX_TOOL_REQUEST_BYTES) return answer(413);
    let given = text;
    for (const [theirs, ours] of remote.tickets) {
      if (!given.includes(theirs)) continue;
      given = given.replaceAll(theirs, ours);
      remote.tickets.delete(theirs);
    }
    const sent: Record<string, string> = { authorization: `Bearer ${server.bearerToken}` };
    for (const name of TOOL_HEADERS) {
      const value = isObject(headers) ? headers[name] : undefined;
      if (isText(value)) sent[name] = value;
    }
    try {
      const response = await fetch(server.url, {
        method: "POST",
        headers: sent,
        body: given,
        signal: remote.calls.signal,
      });
      answer(response.status, response.headers.get("content-type"), await response.text());
    } catch {
      answer(502);
    }
  };

  const open = async (link: Link, asked: RemoteFor, input: OpenSessionInput) => {
    const sid = randomUUID();
    const listeners = new Set<(event: AgentEvent) => void>();
    const unheard: AgentEvent[] = [];
    let state: SessionEvent = { type: "session", status: "starting" };
    /** The one conversation the session says it is: a different one later is not heard. */
    let conversation: string | undefined;
    const remote: Remote = {
      turnId: undefined,
      toolServer: input.toolServer,
      calls: new AbortController(),
      tickets: new Map(),
      emit(event) {
        if (state.status === "closed") return;
        if (event.type === "session") {
          if (event.agentSessionId !== undefined && event.agentSessionId !== conversation) {
            if (conversation === undefined) conversation = event.agentSessionId;
            else {
              const { agentSessionId: _other, ...rest } = event;
              event = rest;
            }
          }
          state = event;
          if (event.status === "closed") {
            link.sessions.delete(sid);
            remote.calls.abort();
          }
        } else if (listeners.size === 0) {
          if (unheard.length < UNHEARD_EVENTS) unheard.push(event);
          return;
        }
        if (event.type === "turn_ended" && event.turnId === remote.turnId) {
          remote.turnId = undefined;
          remote.tickets.clear();
        }
        for (const listener of [...listeners]) listener(event);
      },
    };
    link.sessions.set(sid, remote);
    const { instructions, resumeSessionId, model, effort, mode, fast, permissionMode, rules } =
      input;
    try {
      await call(link, {
        kind: "open",
        sid,
        ...asked,
        instructions,
        ...(resumeSessionId !== undefined && { resumeSessionId }),
        ...(model !== undefined && { model }),
        ...(effort !== undefined && { effort }),
        ...(mode !== undefined && { mode }),
        ...(fast !== undefined && { fast }),
        ...(permissionMode !== undefined && { permissionMode }),
        // Held there by that machine's own program, as here: a bot never runs without its rules.
        ...(rules !== undefined && { rules }),
        // The cards' words come from these there; the token stays here.
        ...(input.toolServer !== undefined && { names: options.names(asked.botId) }),
      });
    } catch (error) {
      link.sessions.delete(sid);
      throw error;
    }
    const ask = (name: string, given?: object) =>
      call(link, { kind: "call", sid, call: name, ...(given && { input: given }) }).then(() => {});
    const session: AgentSession = {
      subscribe(listener) {
        listeners.add(listener);
        listener(state);
        for (const event of unheard.splice(0)) listener(event);
        return () => listeners.delete(listener);
      },
      async startTurn(turn) {
        if (turn.files.length > 0) throw new Error(NO_FILES_THERE);
        remote.turnId = turn.turnId;
        await ask("start", turn).catch((error: unknown) => {
          remote.turnId = undefined;
          throw error;
        });
      },
      async steerTurn(steer) {
        if ((steer.files?.length ?? 0) > 0) throw new Error(NO_FILES_THERE);
        await ask("steer", steer);
      },
      interruptTurn: () => ask("interrupt"),
      respond: (answer) => ask("respond", answer),
      async close() {
        if (state.status === "closed") return;
        await ask("close").catch(() => {});
        remote.emit({ type: "session", status: "closed" });
      },
    };
    return session;
  };

  return {
    link(machineId, send) {
      const link: Link = { send, agents: {}, sessions: new Map(), calls: new Map(), closed: false };
      /** When it was heard on outside a turn, within the past minute. */
      const heard: number[] = [];
      const heardNow = (): boolean => {
        const now = Date.now();
        while (heard.length > 0 && heard[0]! <= now - 60_000) heard.shift();
        if (heard.length >= OUTSIDE_A_TURN_A_MINUTE) return false;
        heard.push(now);
        return true;
      };
      links.set(machineId, link);
      return {
        receive(body) {
          if (link.closed) return;
          switch (body.kind) {
            case "agents": {
              const said = isObject(body.agents) ? body.agents : {};
              link.agents = Object.fromEntries(
                Object.entries(said).flatMap(([agent, value]) => {
                  const capabilities = capabilitiesOf(value);
                  return capabilities === undefined ? [] : [[agent, capabilities]];
                }),
              );
              return;
            }
            case "answer": {
              const waiting = isText(body.id) ? link.calls.get(body.id) : undefined;
              if (waiting === undefined) return;
              link.calls.delete(body.id as string);
              if (body.ok === true) return waiting.resolve(body.value);
              waiting.reject(new Error(isText(body.reason) ? body.reason : "The machine refused."));
              return;
            }
            case "event": {
              // Only a session this engine opened on this machine, and only what the runner reads.
              const remote = isText(body.sid) ? link.sessions.get(body.sid) : undefined;
              if (remote === undefined || !isObject(body.event) || !fitsEvent(body.event)) return;
              if (OUTSIDE_A_TURN.has(body.event.type as string) && !heardNow()) return;
              remote.emit(body.event as unknown as AgentEvent);
              return;
            }
            case "ticket": {
              // A ticket only for the turn its session runs now, as this engine's own makes one.
              const { sid, ticket, turnId, itemId } = body;
              const remote = isText(sid) ? link.sessions.get(sid) : undefined;
              const make = remote?.toolServer?.ticket;
              if (make === undefined || !isText(turnId) || turnId !== remote?.turnId) return;
              if (!isText(ticket) || ticket.length < 16 || ticket.length > ENGINE_PROOF_MAX_CHARS)
                return;
              if (!isName(itemId)) return;
              if (remote.tickets.size >= TICKETS_WAITING) {
                remote.tickets.delete(remote.tickets.keys().next().value!);
              }
              remote.tickets.set(ticket, make(turnId, itemId));
              return;
            }
            case "tool":
              return void tool(link, body);
          }
        },
        close() {
          link.closed = true;
          if (links.get(machineId) === link) links.delete(machineId);
          for (const waiting of link.calls.values()) waiting.reject(new Error(MACHINE_GONE));
          link.calls.clear();
          for (const remote of [...link.sessions.values()]) {
            remote.emit({ type: "session", status: "closed" });
          }
        },
      };
    },
    linked: (machineId) => links.has(machineId),
    adapter(machineId, asked) {
      const link = links.get(machineId);
      if (link === undefined) return undefined;
      return {
        kind: asked.agent,
        capabilities: () => link.agents[asked.agent] ?? NO_CAPABILITIES,
        openSession: (input) => open(link, asked, input),
      };
    },
  };
}

// A made-up Codex for a bot that asks before changes: it says its version, its settings and its
// hooks as a test has them, calls our hook before a command as Codex does, and reports the command
// that came back. No program runs.

import {
  CodexAdapter,
  type AgentTransport,
  type OpenSessionInput,
  type ProgramExit,
} from "../../src/index.ts";
import { HOOK_SERVER_NAME, HOOK_SERVER_TOKEN_VARIABLE } from "../../src/codex/hook-server.ts";
import type { CodexLaunch } from "../../src/codex/launch.ts";
import { shellLine } from "../../src/codex/command-mark.ts";
import { Events, heldClock, MARK_WORD, OUR_ANSWER, OUR_CHECK, OUR_HOOK } from "./replay.ts";

/** A hook of the person's own before a command. */
export const THEIR_HOOK = {
  key: "/made-up/hooks.json:pre_tool_use:0:0",
  eventName: "preToolUse",
  handlerType: "command",
  matcher: "Bash",
  async: false,
  source: "user",
  enabled: true,
  isManaged: false,
  currentHash: "sha256:theirs",
  trustStatus: "trusted",
};

export interface Person {
  version?: string;
  /** Their settings, as one file. */
  settings?: Record<string, unknown>;
  hooks?: readonly (typeof THEIR_HOOK)[];
  /** An administrator lets no hook but their own run. */
  refusesOurs?: boolean;
  /** An administrator's settings, stronger than any a start is given. */
  administrator?: Record<string, unknown>;
  /** Each Codex started after this many answers nothing. */
  silentAfter?: number;
  /** Codex is still ending well after it is stopped. */
  endsSlowly?: boolean;
  /** Codex ends as it starts, whatever it is given, or once it is given our hooks as trusted. */
  ends?: boolean | "with ours";
  /** Codex lets their hooks run also where a start leaves them off. */
  keepsTheirs?: boolean;
  /** What the fingerprints of our hooks end with, in another version of Codex. */
  prints?: string;
}

/** A hook of the person's own on Codex's questions. */
export const THEIR_ANSWER = {
  ...THEIR_HOOK,
  key: "/made-up/hooks.json:permission_request:0:0",
  eventName: "permissionRequest",
};

/** One of our settings, back from the text Codex is given: our own is JSON with `=` for `:`. */
const read = (text: string): Record<string, unknown> =>
  JSON.parse(text.replace(/("(?:[^"\\]|\\.)*")=/gu, "$1:")) as Record<string, unknown>;

/** The value of the setting `name` a start was given, or undefined. */
export const setting = (launch: CodexLaunch, name: string): string | undefined =>
  launch.args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);

const ADDED = { kind: { type: "add" }, diff: "" };

interface Sent {
  method?: string;
  params?: Record<string, unknown>;
}

export class FakeCodex {
  readonly launches: CodexLaunch[] = [];
  readonly events = new Events();
  readonly held = heldClock();
  /** What our side answered Codex's own requests, by their ids. */
  readonly answers = new Map<unknown, unknown>();
  /** All our side sent, in order. */
  readonly sent: Sent[] = [];
  stops = 0;
  person: Person;
  readonly adapter: CodexAdapter;
  #say: (frame: unknown) => void = () => {};
  #trace: (line: unknown) => void = () => {};
  /** The Codex last started ends. */
  end: () => void = () => {};

  constructor(person: Person = {}) {
    this.person = person;
    this.adapter = new CodexAdapter({
      version: "1.2.3",
      clock: this.held.clock,
      markWord: () => MARK_WORD,
      start: (launch) => this.#start(launch),
    });
  }

  async open(input: Partial<OpenSessionInput> = {}) {
    return this.events.record(
      await this.adapter.openSession({
        cwd: "/bots/ana",
        env: { SHELL: "/bin/zsh" },
        instructions: "",
        permissionMode: "ask",
        ...input,
      }),
    );
  }

  #start(launch: CodexLaunch) {
    this.launches.push(launch);
    const listeners = new Set<(frame: unknown) => void>();
    let over: ProgramExit | undefined;
    const exits = new Set<(exit: ProgramExit) => void>();
    const end = (exit: ProgramExit) => {
      if (over !== undefined) return;
      over = exit;
      exits.forEach((listener) => listener(exit));
    };
    const { ends } = this.person;
    const trusts = setting(launch, "hooks.state") !== undefined;
    if (ends === true || (ends === "with ours" && trusts) || this.#noServer(launch))
      queueMicrotask(() => end({ status: "error", error: { code: 1, signal: null } }));
    const say = (frame: unknown) =>
      queueMicrotask(() => listeners.forEach((listener) => listener(frame)));
    const transport: AgentTransport = {
      send: (sent) => {
        if (over !== undefined) return;
        this.sent.push(sent as Sent);
        const { id, method, result } = sent as { id?: number; method?: string; result?: unknown };
        if (method === undefined) return void this.answers.set(id, result);
        if (method === "config/read" && this.#noServer(launch))
          return say({ id, error: { code: -32603, message: "invalid configuration" } });
        const answer = this.#answer(method, launch);
        if (answer !== undefined) say({ id, result: answer });
        if (method === "turn/start")
          say({ method: "turn/started", params: { threadId: "thread", turn: { id: "turn" } } });
      },
      onFrame: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
      onExit: (listener) => {
        exits.add(listener);
        if (over !== undefined) listener(over);
        return () => exits.delete(listener);
      },
    };
    this.end = () => end({ status: "cancelled" });
    this.#say = (frame) => listeners.forEach((listener) => listener(frame));
    return {
      transport,
      onTrace: (listener: (line: unknown) => void) => void (this.#trace = listener),
      stop: () => {
        this.stops += 1;
        if (!this.person.endsSlowly) end({ status: "cancelled" });
      },
    };
  }

  /** Whether a tool server in the settings, with those of `launch`, has no address and no command. */
  #noServer(launch: CodexLaunch): boolean {
    const text = setting(launch, "mcp_servers");
    const { settings, administrator } = this.person;
    const servers = [settings?.mcp_servers, text && read(text), administrator?.mcp_servers].flatMap(
      (table) => Object.entries((table || {}) as Record<string, object>),
    );
    return servers.some(
      ([name]) =>
        !servers.some(([other, its]) => other === name && ("url" in its || "command" in its)),
    );
  }

  #answer(method: string, launch: CodexLaunch): unknown {
    const { version = "0.180.0", settings = {}, hooks = [], silentAfter = Infinity } = this.person;
    if (this.launches.length > silentAfter) return undefined;
    switch (method) {
      case "initialize":
        return { userAgent: `Clawtrate/${version} (Mac OS 15.6.0; arm64)` };
      case "config/read":
        return {
          config: settings,
          layers: [
            {
              name: { type: "legacyManagedConfigTomlFromFile" },
              config: this.person.administrator,
            },
            {
              name: { type: "sessionFlags" },
              config: {
                features: { hooks: true },
                ...Object.fromEntries(
                  ["mcp_servers", "apps", "plugins"].flatMap((name) => {
                    const text = setting(launch, name);
                    return text === undefined ? [] : [[name, read(text)]];
                  }),
                ),
              },
            },
            { name: { type: "user" }, config: settings },
          ],
        };
      case "hooks/list": {
        const state = setting(launch, "hooks.state") ?? "";
        const off = (settings.features as { hooks?: boolean } | undefined)?.hooks === false;
        const on = !off || setting(launch, "features.hooks") === "true";
        const ours = [OUR_HOOK, OUR_CHECK, OUR_ANSWER].filter(
          ({ tool }) =>
            !this.person.refusesOurs &&
            launch.args.some((arg) => arg.includes(JSON.stringify(tool))),
        );
        const theirs = hooks.map((hook) => ({
          ...hook,
          enabled:
            hook.enabled &&
            (this.person.keepsTheirs === true ||
              !state.includes(`${JSON.stringify(hook.key)}={"enabled"=false}`)),
        }));
        return {
          data: on
            ? [
                {
                  hooks: [
                    ...theirs,
                    ...ours.map((hook) => {
                      const currentHash = hook.currentHash + (this.person.prints ?? "");
                      const trusted = state.includes(JSON.stringify(currentHash));
                      const trustStatus = trusted ? "trusted" : "untrusted";
                      return { ...hook, currentHash, trustStatus };
                    }),
                  ],
                },
              ]
            : [],
        };
      }
      case "thread/start":
      case "thread/resume":
        return { thread: { id: "thread" } };
      case "turn/start":
        return { turn: { id: "turn" } };
      case "initialized":
        return undefined;
      default:
        return {};
    }
  }

  say(method: string, params: Record<string, unknown>, id?: unknown) {
    this.#say({ method, params: { threadId: "thread", turnId: "turn", ...params }, id });
  }

  /** A line of its error output: a hook of the person's has ended. */
  theirHookEnded() {
    const span = {
      name: "codex.hooks.command",
      "hook.event_name": "PreToolUse",
      "hook.execution_mode": "sync",
    };
    this.#trace({ fields: { message: "close" }, span });
  }

  /** Codex's `hook/started` for each hook of the call `call`. */
  hooksStart(call: string) {
    for (const { eventName, handlerType, source, key } of [...(this.person.hooks ?? []), OUR_HOOK])
      this.say("hook/started", {
        run: { id: `${key}:${call}`, eventName, handlerType, source, executionMode: "sync" },
      });
  }

  /** Calls our tool as Codex does for a hook; what the hook's output says. */
  async callHook(tool: string, input: Record<string, unknown>): Promise<HookSaid> {
    const launch = this.launches.at(-1)!;
    const url = JSON.parse(setting(launch, `mcp_servers.${HOOK_SERVER_NAME}.url`)!) as string;
    const response = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${launch.env[HOOK_SERVER_TOKEN_VARIABLE]}` },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: tool, arguments: input },
      }),
    });
    const { result } = JSON.parse(/^data: (.*)$/mu.exec(await response.text())![1]!) as {
      result: { isError?: boolean; content: { text: string }[] };
    };
    // A hook that fails blocks what it was asked about (`onFailure`).
    if (result.isError) return { permissionDecision: "deny" };
    const { text } = result.content[0]!;
    return text === ""
      ? {}
      : (JSON.parse(text) as { hookSpecificOutput: HookSaid }).hookSpecificOutput;
  }

  /** Our hook before the tool `name`; what it says. */
  tool(name: string, input: unknown = {}, call = "call-1") {
    return this.callHook("check_tool", { call, turn: "turn", name, input });
  }

  /** Our hook on a question of Codex's; whether it says yes. */
  async question(name: string, input: unknown): Promise<string | undefined> {
    const said = await this.callHook("ask_first", { turn: "turn", cwd: "/bots/ana", name, input });
    return said.decision?.behavior;
  }

  /** Our hook before a command, then the command as it comes back; none when it is refused. */
  async command(command: string, call = "call-1", turn = "turn"): Promise<string | undefined> {
    const said = await this.callHook("hold_command", {
      ...{ call, command, turn, cwd: "/bots/ana" },
    });
    if (said.permissionDecision === "deny") return undefined;
    return said.updatedInput?.command ?? command;
  }

  /** Says a change of the file at `path` begins. */
  changes(path: string, id = "call-1", more: Record<string, unknown> = {}) {
    this.say("item/started", {
      ...more,
      item: { type: "fileChange", id, status: "inProgress", changes: [{ path, ...ADDED }] },
    });
  }

  /** Reports that a command runs. */
  runs(script: string, id = "call-1", more: Record<string, unknown> = {}) {
    const command = shellLine(["/bin/zsh", "-lc", script]);
    this.say("item/started", {
      item: {
        type: "commandExecution",
        id,
        command,
        cwd: "/bots/ana",
        commandActions: [],
        ...more,
      },
    });
  }
}

export interface HookSaid {
  permissionDecision?: "allow" | "deny";
  permissionDecisionReason?: string;
  updatedInput?: { command: string } & Record<string, unknown>;
  decision?: { behavior: "allow" | "deny"; message?: string };
}
